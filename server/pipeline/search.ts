import fs from 'fs';
import path from 'path';
import { createClient, Client } from '@libsql/client';
import { config } from '../config';

/**
 * Keyword search over passages (SQLite FTS5, porter stemming) for ask-the-book. Lives in its own
 * file, data/search.db, because Prisma Migrate treats FTS5 shadow tables as drift and wants to drop
 * them. The index is derived data: it can be rebuilt from Node.text at any time.
 */

let client: Client | null = null;
let ready: Promise<void> | null = null;

function db(): Client {
	if (!client) {
		fs.mkdirSync(config.dataDir, { recursive: true });
		client = createClient({ url: `file:${path.join(config.dataDir, 'search.db')}` });
	}
	return client;
}

async function ensure(): Promise<Client> {
	const c = db();
	if (!ready) {
		ready = c
			.execute(
				"CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(text, title, bookId UNINDEXED, nodeId UNINDEXED, tokenize = 'porter unicode61')",
			)
			.then(() => undefined);
	}
	await ready;
	return c;
}

export interface IndexedPassage {
	nodeId: number;
	title: string;
	text: string;
}

export async function indexBook(bookId: number, passages: IndexedPassage[]): Promise<void> {
	const c = await ensure();
	await c.execute({ sql: 'DELETE FROM passages WHERE bookId = ?', args: [bookId] });
	for (let i = 0; i < passages.length; i += 200) {
		const batch = passages.slice(i, i + 200);
		await c.batch(
			batch.map((p) => ({
				sql: 'INSERT INTO passages (text, title, bookId, nodeId) VALUES (?, ?, ?, ?)',
				args: [p.text, p.title, bookId, p.nodeId],
			})),
			'write',
		);
	}
}

export async function deleteBookIndex(bookId: number): Promise<void> {
	const c = await ensure();
	await c.execute({ sql: 'DELETE FROM passages WHERE bookId = ?', args: [bookId] });
}

const STOP = new Set(
	'a an and are as at be but by can could did do does for from had has have how i if in into is it its me my of on or our so than that the their them then there these they this to was we were what when where which who whom why will with would you your about tell explain say says said book author chapter section'.split(
		' ',
	),
);

/** Turn a free-text question into an FTS5 OR query of quoted terms (no operator injection). */
export function toFtsQuery(question: string): string | null {
	const terms = (question.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || [])
		.map((t) => t.replace(/['’-]/g, ''))
		.filter((t) => t.length >= 3 && !STOP.has(t));
	const unique = [...new Set(terms)].slice(0, 24);
	if (!unique.length) return null;
	return unique.map((t) => `"${t}"`).join(' OR ');
}

export interface SearchHit {
	nodeId: number;
	score: number;
}

/** Best-matching passages of a book; `within` restricts to a set of node ids (section scope). */
export async function searchPassages(
	bookId: number,
	question: string,
	limit = 6,
	within?: Set<number>,
): Promise<SearchHit[]> {
	const q = toFtsQuery(question);
	if (!q) return [];
	const c = await ensure();
	const res = await c.execute({
		sql: 'SELECT nodeId, bm25(passages) AS score FROM passages WHERE passages MATCH ? AND bookId = ? ORDER BY score LIMIT ?',
		args: [q, bookId, within ? 200 : limit],
	});
	const hits = res.rows.map((r) => ({ nodeId: Number(r.nodeId), score: Number(r.score) }));
	return (within ? hits.filter((h) => within.has(h.nodeId)) : hits).slice(0, limit);
}

/** Close the client (tests). */
export function __closeSearch(): void {
	client?.close();
	client = null;
	ready = null;
}
