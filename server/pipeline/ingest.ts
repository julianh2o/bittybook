import fs from 'fs';
import path from 'path';
import { prisma } from '../db';
import { config } from '../config';
import { parseEpub } from '../ingest/epub';
import { buildOutline } from './outline';
import { TNode } from './group';
import { indexBook, IndexedPassage } from './search';
import { kickQueue } from './queue';

export function bookDir(bookId: number): string {
	return path.join(config.dataDir, 'books', String(bookId));
}

/** Absolute path for a path stored relative to the data dir. */
export function dataPath(rel: string): string {
	return path.join(config.dataDir, rel);
}

const yieldLoop = () => new Promise<void>((r) => setImmediate(r));

/**
 * Parse the book's EPUB, store the shaped tree, index passages for search and queue one summary
 * job per node. Raw text is readable as soon as this finishes. Safe to re-run (wipes old nodes).
 */
export async function ingestBook(bookId: number): Promise<void> {
	const book = await prisma.book.findUnique({ where: { id: bookId } });
	if (!book) return;
	try {
		const buf = await fs.promises.readFile(dataPath(book.epubPath));
		const epub = parseEpub(buf);
		const { root } = buildOutline(epub);
		if (!root.children.length) throw new Error('No readable text found in this EPUB');

		let coverPath: string | null = null;
		if (epub.cover) {
			const rel = path.join('books', String(bookId), `cover${epub.cover.ext}`);
			await fs.promises.mkdir(bookDir(bookId), { recursive: true });
			await fs.promises.writeFile(dataPath(rel), epub.cover.data);
			coverPath = rel;
		}

		// post-order index = summarize order (children before parents, chapter by chapter)
		const seq = new Map<TNode, number>();
		let counter = 0;
		const post = (n: TNode) => {
			n.children.forEach(post);
			seq.set(n, counter++);
		};
		post(root);

		await prisma.node.deleteMany({ where: { bookId } });
		const passages: IndexedPassage[] = [];
		const created: number[] = [];
		await prisma.$transaction(
			async (tx) => {
				const insert = async (n: TNode, parentId: number | null, ord: number, depth: number) => {
					const row = await tx.node.create({
						data: {
							bookId,
							parentId,
							ord,
							depth,
							seq: seq.get(n)!,
							kind: n.kind,
							title: n.title.slice(0, 500),
							rawHtml: n.kind === 'passage' ? (n.html ?? '') : null,
							text: n.kind === 'passage' ? (n.text ?? '') : null,
							wordCount: n.words,
						},
						select: { id: true },
					});
					created.push(row.id);
					if (n.kind === 'passage') passages.push({ nodeId: row.id, title: n.title, text: n.text ?? '' });
					for (let i = 0; i < n.children.length; i++) await insert(n.children[i], row.id, i, depth + 1);
				};
				await insert(root, null, 0, 0);
				await tx.job.deleteMany({ where: { bookId } });
				for (let i = 0; i < created.length; i += 500) {
					await tx.job.createMany({ data: created.slice(i, i + 500).map((nodeId) => ({ bookId, nodeId })) });
				}
			},
			{ timeout: 120_000, maxWait: 30_000 },
		);
		await yieldLoop();
		await indexBook(bookId, passages);

		await prisma.book.update({
			where: { id: bookId },
			data: {
				title: epub.title.slice(0, 500),
				author: epub.author,
				description: epub.description,
				coverPath,
				wordCount: root.words,
				status: 'ready',
				error: null,
			},
		});
		kickQueue();
	} catch (err) {
		console.error(`[ingest] book ${bookId} failed:`, err);
		await prisma.book.update({
			where: { id: bookId },
			data: { status: 'failed', error: (err as Error).message.slice(0, 500) },
		});
	}
}

/** Re-run ingest for books a restart interrupted. */
export async function resumeIngests(): Promise<void> {
	const stuck = await prisma.book.findMany({ where: { status: 'ingesting' }, select: { id: true } });
	for (const b of stuck) await ingestBook(b.id);
}
