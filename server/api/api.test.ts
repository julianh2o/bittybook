import fs from 'fs';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import apiRouter from './index';
import { prisma } from '../db';
import { config } from '../config';
import { pickJob, retryFailed } from '../pipeline/queue';
import { searchPassages } from '../pipeline/search';

const FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'art-of-war.epub');

const app = express();
app.use(express.json());
app.use('/api', apiRouter);

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 15000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn();
		if (v) return v;
		if (Date.now() > end) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 100));
	}
}

describe('books API (Strata not configured)', () => {
	let bookId = 0;

	afterAll(async () => {
		await prisma.book.deleteMany({});
	});

	it('returns JSON 404s for unknown routes', async () => {
		const res = await request(app).get('/api/undefined-route');
		expect(res.status).toBe(404);
		expect(res.body.error).toBe('Not found');
	});

	it('reports summaries as off', async () => {
		const res = await request(app).get('/api/status');
		expect(res.body.llm.enabled).toBe(false);
		expect(res.body.strata).toBe('off');
	});

	it('rejects files that are not EPUBs', async () => {
		const res = await request(app).post('/api/books').attach('files', Buffer.from('hello'), 'notes.txt');
		expect(res.status).toBe(400);
		expect(res.body.rejected[0].name).toBe('notes.txt');
		expect(await prisma.book.count()).toBe(0);
	});

	it('uploads an EPUB and ingests it in the background', async () => {
		const res = await request(app).post('/api/books').attach('files', FIXTURE);
		expect(res.status).toBe(201);
		bookId = res.body.books[0].id;
		expect(res.body.books[0].status).toBe('ingesting');
		const book = await waitFor(async () => {
			const r = await request(app).get(`/api/books/${bookId}`);
			return r.body.book.status !== 'ingesting' && r.body.book;
		});
		expect(book.title).toBe('The Art of War');
		expect(book.hasCover).toBe(true);
		// raw text is readable right away; summaries are off without Strata
		expect(book.status).toBe('summaries_off');
		expect(book.progress.total).toBeGreaterThan(50);
		expect(fs.existsSync(path.join(config.dataDir, 'books', String(bookId), 'book.epub'))).toBe(true);
	});

	it('serves the cover', async () => {
		const res = await request(app).get(`/api/books/${bookId}/cover`);
		expect(res.status).toBe(200);
		expect(res.headers['content-type']).toMatch(/image\/jpeg/);
	});

	it('serves the tree skeleton without raw text', async () => {
		const res = await request(app).get(`/api/books/${bookId}/tree`);
		expect(res.status).toBe(200);
		const nodes = res.body.nodes as {
			id: number;
			parentId: number | null;
			kind: string;
			rawHtml?: string;
			bullets: unknown[];
		}[];
		expect(nodes.filter((n) => n.parentId === null)).toHaveLength(1);
		expect(nodes.every((n) => n.rawHtml === undefined && Array.isArray(n.bullets))).toBe(true);
		const ids = new Set(nodes.map((n) => n.id));
		expect(nodes.every((n) => n.parentId === null || ids.has(n.parentId))).toBe(true);
	});

	it('serves every original passage under a node, in reading order', async () => {
		const { body } = await request(app).get(`/api/books/${bookId}/tree`);
		const root = body.nodes.find((n: { parentId: number | null }) => n.parentId === null);
		const all = await request(app).get(`/api/nodes/${root.id}/original`);
		const passages = all.body.passages as { id: number; rawHtml: string; title: string }[];
		expect(passages.length).toBe(body.nodes.filter((n: { kind: string }) => n.kind === 'passage').length);
		const html = passages.map((p) => p.rawHtml).join('\n');
		expect(html.indexOf('LAYING PLANS') < 0 || html.indexOf('All warfare is based on deception') > 0).toBe(true);
		expect(html.indexOf('Sun Tzŭ said: In the practical art of war')).toBeGreaterThan(
			html.indexOf('All warfare is based on deception'),
		);
		expect(html).not.toMatch(/<script|onclick|class=/i);
	});

	it('indexes passages for keyword search', async () => {
		const hits = await searchPassages(bookId, 'Which kinds of spies are there?');
		expect(hits.length).toBeGreaterThan(0);
		const top = await prisma.node.findUnique({ where: { id: hits[0].nodeId } });
		expect(top?.text?.toLowerCase()).toContain('spies');
	});

	it('queues children before parents', async () => {
		const job = await pickJob();
		const node = await prisma.node.findUnique({ where: { id: job!.nodeId } });
		expect(node?.kind).toBe('passage');
		// finish every passage of the first chapter-ish parent: the parent becomes runnable
		const parent = await prisma.node.findUnique({ where: { id: node!.parentId! }, include: { children: true } });
		await prisma.node.updateMany({
			where: { id: { in: parent!.children.map((c) => c.id) } },
			data: { status: 'done' },
		});
		await prisma.job.updateMany({
			where: { nodeId: { in: parent!.children.map((c) => c.id) } },
			data: { status: 'done' },
		});
		const next = await pickJob();
		expect(next!.nodeId).toBe(parent!.id);
	});

	it('retries failed nodes', async () => {
		const job = await pickJob();
		await prisma.node.update({ where: { id: job!.nodeId }, data: { status: 'failed', error: 'boom' } });
		await prisma.job.update({ where: { id: job!.id }, data: { status: 'failed', attempts: 3 } });
		const st = await request(app).get(`/api/books/${bookId}`);
		expect(st.body.book.progress.failed).toBe(1);
		const res = await request(app).post(`/api/nodes/${job!.nodeId}/retry`);
		expect(res.body.retried).toBe(1);
		const after = await prisma.job.findUnique({ where: { id: job!.id } });
		expect(after?.status).toBe('queued');
		expect(after?.attempts).toBe(0);
		expect(await retryFailed({ bookId })).toBe(0);
	});

	it('refuses chat while Strata is not configured', async () => {
		const res = await request(app).post(`/api/books/${bookId}/chat`).send({ question: 'What is deception?' });
		expect(res.status).toBe(503);
		expect(res.body.error).toMatch(/off/);
	});

	it('deletes a book with its files and search rows', async () => {
		const res = await request(app).delete(`/api/books/${bookId}`);
		expect(res.body.ok).toBe(true);
		expect(await prisma.node.count({ where: { bookId } })).toBe(0);
		expect(fs.existsSync(path.join(config.dataDir, 'books', String(bookId)))).toBe(false);
		expect(await searchPassages(bookId, 'spies')).toEqual([]);
		expect((await request(app).get(`/api/books/${bookId}`)).status).toBe(404);
	});
});
