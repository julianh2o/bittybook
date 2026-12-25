import path from 'path';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatMessageIn, StreamHandlers } from '../llm';

// Strata stand-in: always healthy; "answers" by citing the first passage id it was given.
const seen: { messages: ChatMessageIn[] }[] = [];
vi.mock('../llm', async (orig) => {
	const real = await orig<typeof import('../llm')>();
	return {
		...real,
		llmEnabled: () => true,
		health: async () => ({ state: 'ready', model: 'fake', checkedAt: Date.now() }),
		stream: async (messages: ChatMessageIn[], h: StreamHandlers) => {
			seen.push({ messages });
			const system = messages[0].content;
			const passageId = /PASSAGES[\s\S]*?\[#(\d+)\]/.exec(system)?.[1];
			h.onReasoning?.();
			const answer = `Spies come in five kinds [#${passageId}]. Also see [#999999].`;
			for (const part of answer.match(/.{1,12}/g) ?? []) h.onText(part);
			return answer;
		},
	};
});

const { default: apiRouter } = await import('./index');
const { prisma } = await import('../db');
const { ingestBook } = await import('../pipeline/ingest');

const FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'art-of-war.epub');
const app = express();
app.use(express.json());
app.use('/api', apiRouter);

function parseSse(text: string) {
	return text
		.split('\n\n')
		.filter((b) => b.startsWith('event:'))
		.map((b) => {
			const [ev, data] = b.split('\n');
			return { event: ev.slice(6).trim(), data: JSON.parse(data.slice(5)) };
		});
}

describe('ask the book (SSE, mocked Strata)', () => {
	let bookId = 0;

	beforeAll(async () => {
		const res = await request(app).post('/api/books').attach('files', FIXTURE);
		bookId = res.body.books[0].id;
		// the upload route ingests in the background; make sure it's finished
		for (let i = 0; i < 150; i++) {
			const b = await prisma.book.findUnique({ where: { id: bookId } });
			if (b?.status !== 'ingesting') break;
			await new Promise((r) => setTimeout(r, 100));
		}
		await ingestBook(bookId);
	});

	afterAll(async () => {
		await prisma.book.deleteMany({});
	});

	it('streams an answer, grounds it in matching passages and keeps only real citations', async () => {
		const res = await request(app)
			.post(`/api/books/${bookId}/chat`)
			.send({ question: 'What kinds of spies does Sun Tzu describe?' })
			.buffer(true)
			.parse((r, cb) => {
				let data = '';
				r.on('data', (c: Buffer) => (data += c.toString()));
				r.on('end', () => cb(null, data));
			});
		expect(res.headers['content-type']).toMatch(/text\/event-stream/);
		const events = parseSse(res.body as string);
		expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(['user', 'status', 'text', 'done']));
		const text = events
			.filter((e) => e.event === 'text')
			.map((e) => e.data.delta)
			.join('');
		expect(text).toMatch(/^Spies come in five kinds \[#\d+\]/);
		const done = events.find((e) => e.event === 'done')!.data;
		expect(done.citations).toHaveLength(1);
		expect(done.citations).not.toContain(999999);

		// the prompt carried the outline and keyword-matched original text
		const system = seen[0].messages[0].content;
		expect(system).toContain('SCOPE: the whole book');
		expect(system.toLowerCase()).toContain('spies');

		// history is stored per book
		const hist = await request(app).get(`/api/books/${bookId}/chat`);
		expect(hist.body.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
	});

	it('scopes retrieval to a section', async () => {
		const chapter = await prisma.node.findFirst({ where: { bookId, title: { startsWith: 'Chapter XIII' } } });
		expect(chapter).toBeTruthy();
		seen.length = 0;
		await request(app)
			.post(`/api/books/${bookId}/chat`)
			.send({ question: 'What about spies?', scopeNodeId: chapter!.id })
			.buffer(true)
			.parse((r, cb) => {
				r.on('data', () => {});
				r.on('end', () => cb(null, ''));
			});
		const system = seen[0].messages[0].content;
		expect(system).toContain('SCOPE: ');
		expect(system).toContain('Chapter XIII');
		// earlier history rides along for follow-ups
		expect(seen[0].messages.some((m) => m.role === 'assistant')).toBe(true);
	});

	it('clears history', async () => {
		await request(app).delete(`/api/books/${bookId}/chat`);
		const hist = await request(app).get(`/api/books/${bookId}/chat`);
		expect(hist.body.messages).toEqual([]);
	});
});
