import fs from 'fs';
import path from 'path';
import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { prisma } from '../db';
import { config } from '../config';
import { health, llmInfo } from '../llm';
import { bookDir, dataPath, ingestBook } from '../pipeline/ingest';
import { progressFor, queueState, retryFailed, secondsPerCall, BookProgress } from '../pipeline/queue';
import { deleteBookIndex } from '../pipeline/search';
import { parseStoredBullets } from '../pipeline/summarize';

const router = Router();

function idParam(req: Request, name = 'id'): number | null {
	const raw = req.params[name];
	const n = Number(Array.isArray(raw) ? raw[0] : raw);
	return Number.isInteger(n) && n > 0 ? n : null;
}

export type DerivedStatus =
	| 'ingesting'
	| 'ingest_failed'
	| 'processing'
	| 'waiting'
	| 'summaries_off'
	| 'ready'
	| 'failed';

/** Number of a book's unfinished nodes that can still be summarized (not blocked behind a failed node). */
async function runnableJobs(bookId: number): Promise<number> {
	const nodes = await prisma.node.findMany({ where: { bookId }, select: { id: true, parentId: true, status: true } });
	const parent = new Map(nodes.map((n) => [n.id, n.parentId]));
	const blocked = new Set<number>();
	for (const n of nodes) {
		if (n.status !== 'failed') continue;
		let p = parent.get(n.id) ?? null;
		while (p !== null && !blocked.has(p)) {
			blocked.add(p);
			p = parent.get(p) ?? null;
		}
	}
	return nodes.filter((n) => n.status === 'pending' && !blocked.has(n.id)).length;
}

async function deriveStatus(book: { id: number; status: string }, p: BookProgress | undefined): Promise<DerivedStatus> {
	if (book.status === 'ingesting') return 'ingesting';
	if (book.status === 'failed') return 'ingest_failed';
	if (!p || p.total === 0) return 'ingesting';
	if (p.pending === 0) return p.failed ? 'failed' : 'ready';
	if (p.failed && (await runnableJobs(book.id)) === 0) return 'failed';
	const strata = queueState().strata;
	if (strata === 'off') return 'summaries_off';
	if (strata !== 'ready') return 'waiting';
	return 'processing';
}

type BookRow = {
	id: number;
	title: string;
	author: string | null;
	description: string | null;
	blurb: string | null;
	coverPath: string | null;
	status: string;
	error: string | null;
	wordCount: number;
	createdAt: Date;
};

async function bookDtos(books: BookRow[]) {
	const progress = await progressFor(books.map((b) => b.id));
	const spc = await secondsPerCall();
	return Promise.all(
		books.map(async (b) => {
			const p = progress.get(b.id);
			const status = await deriveStatus(b, p);
			const remaining = p ? p.pending : 0;
			return {
				id: b.id,
				title: b.title,
				author: b.author,
				description: b.description,
				blurb: b.blurb,
				hasCover: Boolean(b.coverPath),
				status,
				error: b.error,
				wordCount: b.wordCount,
				createdAt: b.createdAt,
				progress: p ?? null,
				etaSeconds: (status === 'processing' || status === 'waiting') && spc ? Math.round(remaining * spc) : null,
			};
		}),
	);
}

router.get('/health', (_req, res) => {
	res.json({ ok: true });
});

router.get('/status', async (_req, res) => {
	const h = await health();
	const q = queueState();
	res.json({
		llm: llmInfo(),
		strata: h.state,
		strataModel: h.model,
		running: q.running,
		lastError: q.lastError,
		secondsPerCall: await secondsPerCall(),
	});
});

router.get('/books', async (_req, res) => {
	const books = await prisma.book.findMany({ orderBy: { createdAt: 'desc' } });
	res.json({ books: await bookDtos(books) });
});

router.get('/books/:id', async (req, res) => {
	const id = idParam(req);
	const book = id ? await prisma.book.findUnique({ where: { id } }) : null;
	if (!book) return res.status(404).json({ error: 'Book not found' });
	const [dto] = await bookDtos([book]);
	res.json({ book: dto });
});

// ---- upload
const uploadDir = () => path.join(config.dataDir, 'uploads');
const upload = multer({
	storage: multer.diskStorage({
		destination: (_req, _file, cb) => {
			fs.mkdirSync(uploadDir(), { recursive: true });
			cb(null, uploadDir());
		},
		filename: (_req, _file, cb) => cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}.epub`),
	}),
	limits: { fileSize: config.maxUploadBytes, files: 25 },
});

function isZip(file: string): boolean {
	const fd = fs.openSync(file, 'r');
	try {
		const b = Buffer.alloc(4);
		fs.readSync(fd, b, 0, 4, 0);
		return b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
	} finally {
		fs.closeSync(fd);
	}
}

router.post(
	'/books',
	(req: Request, res: Response, next: NextFunction) => {
		// @types/multer still targets Express 4 request types
		const handler = upload.array('files', 25) as unknown as (
			req: Request,
			res: Response,
			cb: (err: unknown) => void,
		) => void;
		handler(req, res, (err: unknown) => {
			if (!err) return next();
			const e = err as { code?: string; message?: string };
			if (e.code === 'LIMIT_FILE_SIZE') {
				return res
					.status(413)
					.json({ error: `That file is over the ${Math.round(config.maxUploadBytes / 1048576)} MB limit` });
			}
			return res.status(400).json({ error: e.message || 'Upload failed' });
		});
	},
	async (req, res) => {
		const files = (req.files as Express.Multer.File[] | undefined) ?? [];
		if (!files.length) return res.status(400).json({ error: 'Choose one or more .epub files' });
		const created: number[] = [];
		const rejected: { name: string; reason: string }[] = [];
		for (const f of files) {
			const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
			if (!/\.epub$/i.test(name) || !isZip(f.path)) {
				rejected.push({ name, reason: 'Only EPUB files are supported' });
				await fs.promises.rm(f.path, { force: true });
				continue;
			}
			const book = await prisma.book.create({
				data: { title: name.replace(/\.epub$/i, ''), epubPath: '', status: 'ingesting' },
			});
			const rel = path.join('books', String(book.id), 'book.epub');
			await fs.promises.mkdir(bookDir(book.id), { recursive: true });
			await fs.promises.rename(f.path, dataPath(rel));
			await prisma.book.update({ where: { id: book.id }, data: { epubPath: rel } });
			created.push(book.id);
		}
		// ingest in the background, one book after another
		void (async () => {
			for (const id of created) await ingestBook(id);
		})();
		const books = await prisma.book.findMany({ where: { id: { in: created } }, orderBy: { id: 'asc' } });
		res.status(created.length ? 201 : 400).json({ books: await bookDtos(books), rejected });
	},
);

router.delete('/books/:id', async (req, res) => {
	const id = idParam(req);
	const book = id ? await prisma.book.findUnique({ where: { id } }) : null;
	if (!book || !id) return res.status(404).json({ error: 'Book not found' });
	await prisma.book.delete({ where: { id } });
	await deleteBookIndex(id).catch(() => {});
	await fs.promises.rm(bookDir(id), { recursive: true, force: true });
	res.json({ ok: true });
});

router.get('/books/:id/cover', async (req, res) => {
	const id = idParam(req);
	const book = id ? await prisma.book.findUnique({ where: { id }, select: { coverPath: true } }) : null;
	if (!book?.coverPath) return res.status(404).json({ error: 'No cover' });
	res.setHeader('Cache-Control', 'public, max-age=86400');
	res.sendFile(dataPath(book.coverPath), { dotfiles: 'allow' });
});

/** The whole tree skeleton: every node's title, headline and bullets (no raw text). */
router.get('/books/:id/tree', async (req, res) => {
	const id = idParam(req);
	const book = id ? await prisma.book.findUnique({ where: { id } }) : null;
	if (!book || !id) return res.status(404).json({ error: 'Book not found' });
	const nodes = await prisma.node.findMany({
		where: { bookId: id },
		orderBy: [{ depth: 'asc' }, { ord: 'asc' }],
		select: {
			id: true,
			parentId: true,
			ord: true,
			depth: true,
			kind: true,
			title: true,
			headline: true,
			bullets: true,
			status: true,
			error: true,
			wordCount: true,
		},
	});
	const [dto] = await bookDtos([book]);
	res.json({
		book: dto,
		nodes: nodes.map((n) => ({ ...n, bullets: parseStoredBullets(n.bullets) })),
	});
});

/** All raw passages under a node, in reading order (the "read original" pane and passage text). */
router.get('/nodes/:id/original', async (req, res) => {
	const id = idParam(req);
	if (!id) return res.status(404).json({ error: 'Node not found' });
	const node = await prisma.node.findUnique({ where: { id }, select: { id: true, bookId: true, title: true } });
	if (!node) return res.status(404).json({ error: 'Node not found' });
	const rows = await prisma.$queryRawUnsafe<{ id: number }[]>(
		`WITH RECURSIVE sub(id) AS (
		   SELECT id FROM "Node" WHERE id = ?
		   UNION ALL SELECT n.id FROM "Node" n JOIN sub ON n.parentId = sub.id
		 ) SELECT sub.id AS id FROM sub`,
		id,
	);
	const passages = await prisma.node.findMany({
		where: { id: { in: rows.map((r) => Number(r.id)) }, kind: 'passage' },
		orderBy: { seq: 'asc' },
		select: { id: true, title: true, rawHtml: true, wordCount: true },
	});
	res.json({ node, passages });
});

router.post('/books/:id/retry', async (req, res) => {
	const id = idParam(req);
	if (!id) return res.status(404).json({ error: 'Book not found' });
	const book = await prisma.book.findUnique({ where: { id } });
	if (!book) return res.status(404).json({ error: 'Book not found' });
	if (book.status === 'failed') {
		await prisma.book.update({ where: { id }, data: { status: 'ingesting', error: null } });
		void ingestBook(id);
		return res.json({ retried: 0, reingest: true });
	}
	res.json({ retried: await retryFailed({ bookId: id }) });
});

router.post('/nodes/:id/retry', async (req, res) => {
	const id = idParam(req);
	if (!id) return res.status(404).json({ error: 'Node not found' });
	res.json({ retried: await retryFailed({ nodeId: id }) });
});

export default router;
