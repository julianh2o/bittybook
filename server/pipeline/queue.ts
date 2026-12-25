import { prisma } from '../db';
import { health, llmEnabled, LlmUnavailableError, StrataState } from '../llm';
import { summarizeNode } from './summarize';

/**
 * Persistent summary queue. Jobs live in SQLite (one per node), run one at a time, children before
 * parents, oldest book first. While Strata's /health isn't `loaded` the queue pauses (jobs stay
 * queued, nothing fails) and resumes by itself when Strata comes back.
 */

export const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [20_000, 90_000, 300_000];
const IDLE_POLL_MS = 3000;
const OFFLINE_POLL_MS = 15_000;

export interface QueueState {
	strata: StrataState;
	running: { bookId: number; nodeId: number; since: number } | null;
	lastError: string | null;
}

const state: QueueState = { strata: llmEnabled() ? 'offline' : 'off', running: null, lastError: null };
let started = false;
let stopping = false;
let wake: (() => void) | null = null;
let loopDone: Promise<void> | null = null;
let abort: AbortController | null = null;

export function queueState(): QueueState {
	return { ...state, running: state.running ? { ...state.running } : null };
}

/** Nudge the loop (new book, retry) instead of waiting for the next poll. */
export function kickQueue(): void {
	wake?.();
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => {
		const t = setTimeout(() => {
			wake = null;
			resolve();
		}, ms);
		wake = () => {
			clearTimeout(t);
			wake = null;
			resolve();
		};
	});
}

/** Next runnable job: queued, past its backoff, every child of its node already done. */
export async function pickJob(
	now = Date.now(),
): Promise<{ id: number; nodeId: number; bookId: number; attempts: number } | null> {
	const rows = await prisma.$queryRawUnsafe<{ id: number; nodeId: number; bookId: number; attempts: number }[]>(
		`SELECT j.id AS id, j.nodeId AS nodeId, j.bookId AS bookId, j.attempts AS attempts
		 FROM "Job" j
		 JOIN "Node" n ON n.id = j.nodeId
		 JOIN "Book" b ON b.id = j.bookId
		 WHERE j.status = 'queued' AND j.runAfter <= ? AND b.status = 'ready'
		   AND NOT EXISTS (SELECT 1 FROM "Node" c WHERE c.parentId = n.id AND c.status != 'done')
		 ORDER BY b.id ASC, n.seq ASC
		 LIMIT 1`,
		now,
	);
	const r = rows[0];
	return r
		? { id: Number(r.id), nodeId: Number(r.nodeId), bookId: Number(r.bookId), attempts: Number(r.attempts) }
		: null;
}

/** Run one job if Strata is ready and work is waiting. Returns true when a job ran. */
export async function tick(): Promise<boolean> {
	if (!llmEnabled()) {
		state.strata = 'off';
		return false;
	}
	const job = await pickJob();
	if (!job) {
		// still keep the Strata badge fresh for the UI
		state.strata = (await health()).state;
		return false;
	}
	const h = await health();
	state.strata = h.state;
	if (h.state !== 'ready') return false;

	await prisma.job.update({ where: { id: job.id }, data: { status: 'running' } });
	state.running = { bookId: job.bookId, nodeId: job.nodeId, since: Date.now() };
	abort = new AbortController();
	const t0 = Date.now();
	try {
		await summarizeNode(job.nodeId, abort.signal);
		await prisma.job.update({
			where: { id: job.id },
			data: { status: 'done', durationMs: Date.now() - t0, lastError: null },
		});
		state.lastError = null;
	} catch (err) {
		const msg = (err as Error).message || String(err);
		state.lastError = msg;
		if (err instanceof LlmUnavailableError || stopping) {
			// Strata went away mid-call (or we're shutting down): wait, don't count it
			await prisma.job.update({ where: { id: job.id }, data: { status: 'queued', lastError: msg } }).catch(() => {});
			state.strata = stopping ? state.strata : 'offline';
		} else {
			const attempts = job.attempts + 1;
			if (attempts >= MAX_ATTEMPTS) {
				await prisma.job
					.update({ where: { id: job.id }, data: { status: 'failed', attempts, lastError: msg } })
					.catch(() => {});
				await prisma.node
					.update({ where: { id: job.nodeId }, data: { status: 'failed', error: msg.slice(0, 500) } })
					.catch(() => {});
			} else {
				await prisma.job
					.update({
						where: { id: job.id },
						data: { status: 'queued', attempts, lastError: msg, runAfter: Date.now() + BACKOFF_MS[attempts - 1] },
					})
					.catch(() => {});
			}
			console.warn(`[queue] node ${job.nodeId} attempt ${attempts} failed: ${msg}`);
		}
	} finally {
		state.running = null;
		abort = null;
	}
	return true;
}

async function loop(): Promise<void> {
	while (!stopping) {
		let ran = false;
		try {
			ran = await tick();
		} catch (err) {
			console.error('[queue] tick failed:', err);
		}
		if (stopping) break;
		if (!ran) await sleep(state.strata === 'ready' || state.strata === 'off' ? IDLE_POLL_MS : OFFLINE_POLL_MS);
		else await new Promise((r) => setImmediate(r));
	}
}

export async function startQueue(): Promise<void> {
	if (started) return;
	started = true;
	stopping = false;
	// a restart mid-call leaves jobs "running": put them back
	await prisma.job.updateMany({ where: { status: 'running' }, data: { status: 'queued' } });
	loopDone = loop();
}

export async function stopQueue(): Promise<void> {
	if (!started) return;
	stopping = true;
	abort?.abort();
	wake?.();
	await loopDone;
	started = false;
}

export interface BookProgress {
	total: number;
	done: number;
	failed: number;
	pending: number;
	percent: number;
}

export async function progressFor(bookIds: number[]): Promise<Map<number, BookProgress>> {
	const out = new Map<number, BookProgress>();
	if (!bookIds.length) return out;
	const rows = await prisma.node.groupBy({
		by: ['bookId', 'status'],
		where: { bookId: { in: bookIds } },
		_count: { _all: true },
	});
	for (const id of bookIds) out.set(id, { total: 0, done: 0, failed: 0, pending: 0, percent: 0 });
	for (const r of rows) {
		const p = out.get(r.bookId)!;
		const n = r._count._all;
		p.total += n;
		if (r.status === 'done') p.done += n;
		else if (r.status === 'failed') p.failed += n;
		else p.pending += n;
	}
	for (const p of out.values()) p.percent = p.total ? Math.floor((p.done / p.total) * 100) : 0;
	return out;
}

/** Average seconds per Strata call over the last 30 finished jobs (null until measured). */
export async function secondsPerCall(): Promise<number | null> {
	const recent = await prisma.job.findMany({
		where: { status: 'done', durationMs: { not: null } },
		orderBy: { updatedAt: 'desc' },
		take: 30,
		select: { durationMs: true },
	});
	if (!recent.length) return null;
	return recent.reduce((s, j) => s + (j.durationMs ?? 0), 0) / recent.length / 1000;
}

/** Re-queue failed work: a single node, or every failed node of a book. */
export async function retryFailed(where: { bookId: number } | { nodeId: number }): Promise<number> {
	const nodeWhere =
		'bookId' in where ? { bookId: where.bookId, status: 'failed' } : { id: where.nodeId, status: 'failed' };
	const nodes = await prisma.node.findMany({ where: nodeWhere, select: { id: true } });
	if (!nodes.length) return 0;
	const ids = nodes.map((n) => n.id);
	await prisma.node.updateMany({ where: { id: { in: ids } }, data: { status: 'pending', error: null } });
	await prisma.job.updateMany({
		where: { nodeId: { in: ids } },
		data: { status: 'queued', attempts: 0, runAfter: 0, lastError: null },
	});
	kickQueue();
	return ids.length;
}
