import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

let strata: 'ready' | 'offline' = 'offline';
vi.mock('../llm', async (orig) => {
	const real = await orig<typeof import('../llm')>();
	return {
		...real,
		llmEnabled: () => true,
		health: async () => ({ state: strata, model: 'fake', checkedAt: Date.now() }),
	};
});
const summarizeNode = vi.fn();
vi.mock('./summarize', async (orig) => {
	const real = await orig<typeof import('./summarize')>();
	return { ...real, summarizeNode: (...a: unknown[]) => summarizeNode(...a) };
});

const { prisma } = await import('../db');
const { tick, queueState, MAX_ATTEMPTS } = await import('./queue');
const { LlmUnavailableError, LlmReplyError } = await import('../llm');

describe('summary queue', () => {
	let bookId = 0;
	let passageId = 0;

	beforeAll(async () => {
		const book = await prisma.book.create({ data: { title: 'Queue test', epubPath: 'x', status: 'ready' } });
		bookId = book.id;
		const root = await prisma.node.create({
			data: { bookId, ord: 0, depth: 0, seq: 1, kind: 'book', title: 'Queue test' },
		});
		const p = await prisma.node.create({
			data: { bookId, parentId: root.id, ord: 0, depth: 1, seq: 0, kind: 'passage', title: 'P', text: 't' },
		});
		passageId = p.id;
		await prisma.job.createMany({
			data: [
				{ bookId, nodeId: p.id },
				{ bookId, nodeId: root.id },
			],
		});
	});
	afterAll(async () => {
		await prisma.book.delete({ where: { id: bookId } });
	});
	beforeEach(() => {
		// (no arrow-return: a function returned from beforeEach is run as teardown)
		summarizeNode.mockReset();
	});

	it('pauses (nothing runs, nothing fails) while Strata is down', async () => {
		strata = 'offline';
		expect(await tick()).toBe(false);
		expect(queueState().strata).toBe('offline');
		expect(summarizeNode).not.toHaveBeenCalled();
		const job = await prisma.job.findUnique({ where: { nodeId: passageId } });
		expect(job).toMatchObject({ status: 'queued', attempts: 0 });
	});

	it('does not count a call that died because Strata went away', async () => {
		strata = 'ready';
		summarizeNode.mockRejectedValueOnce(new LlmUnavailableError('gone'));
		expect(await tick()).toBe(true);
		const job = await prisma.job.findUnique({ where: { nodeId: passageId } });
		expect(job).toMatchObject({ status: 'queued', attempts: 0 });
	});

	it('backs off on a bad reply, then fails the node after the last attempt', async () => {
		strata = 'ready';
		summarizeNode.mockRejectedValue(new LlmReplyError('empty content'));
		expect(await tick()).toBe(true);
		let job = await prisma.job.findUnique({ where: { nodeId: passageId } });
		expect(job?.attempts).toBe(1);
		expect(job!.runAfter).toBeGreaterThan(Date.now());
		// backoff: not runnable yet, and the parent is still blocked
		expect(await tick()).toBe(false);
		for (let i = 1; i < MAX_ATTEMPTS; i++) {
			await prisma.job.update({ where: { nodeId: passageId }, data: { runAfter: 0 } });
			await tick();
		}
		job = await prisma.job.findUnique({ where: { nodeId: passageId } });
		expect(job?.status).toBe('failed');
		const node = await prisma.node.findUnique({ where: { id: passageId } });
		expect(node).toMatchObject({ status: 'failed', error: 'empty content' });
	});

	it('runs children before parents and records the call time', async () => {
		strata = 'ready';
		await prisma.node.update({ where: { id: passageId }, data: { status: 'pending', error: null } });
		await prisma.job.update({ where: { nodeId: passageId }, data: { status: 'queued', attempts: 0, runAfter: 0 } });
		summarizeNode.mockImplementation(async (id: number) => {
			await prisma.node.update({ where: { id }, data: { status: 'done' } });
		});
		await tick();
		await tick();
		expect(summarizeNode.mock.calls.map((c) => c[0])).toEqual([passageId, expect.any(Number)]);
		expect(summarizeNode.mock.calls[1][0]).not.toBe(passageId);
		const jobs = await prisma.job.findMany({ where: { bookId } });
		expect(jobs.every((j) => j.status === 'done' && j.durationMs !== null)).toBe(true);
	});
});
