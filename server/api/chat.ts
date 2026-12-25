import { Router, Request } from 'express';
import { prisma } from '../db';
import { health, llmEnabled, stream, ChatMessageIn } from '../llm';
import { searchPassages } from '../pipeline/search';
import { parseStoredBullets } from '../pipeline/summarize';

const router = Router();

function idParam(req: Request, name = 'id'): number | null {
	const raw = req.params[name];
	const n = Number(Array.isArray(raw) ? raw[0] : raw);
	return Number.isInteger(n) && n > 0 ? n : null;
}

function messageDto(m: {
	id: number;
	role: string;
	content: string;
	citations: string | null;
	scopeNodeId: number | null;
	createdAt: Date;
}) {
	let citations: number[] = [];
	try {
		citations = m.citations ? (JSON.parse(m.citations) as number[]) : [];
	} catch {
		citations = [];
	}
	return { id: m.id, role: m.role, content: m.content, citations, scopeNodeId: m.scopeNodeId, createdAt: m.createdAt };
}

router.get('/books/:id/chat', async (req, res) => {
	const id = idParam(req);
	if (!id) return res.status(404).json({ error: 'Book not found' });
	const messages = await prisma.chatMessage.findMany({ where: { bookId: id }, orderBy: { id: 'asc' } });
	res.json({ messages: messages.map(messageDto) });
});

router.delete('/books/:id/chat', async (req, res) => {
	const id = idParam(req);
	if (!id) return res.status(404).json({ error: 'Book not found' });
	await prisma.chatMessage.deleteMany({ where: { bookId: id } });
	res.json({ ok: true });
});

interface TreeNode {
	id: number;
	parentId: number | null;
	kind: string;
	title: string;
	headline: string | null;
	bullets: string | null;
}

/** Ids cited as [#123] in an answer. */
export function citedIds(text: string): number[] {
	const out: number[] = [];
	for (const m of text.matchAll(/\[#(\d+)\]/g)) {
		const n = Number(m[1]);
		if (!out.includes(n)) out.push(n);
	}
	return out;
}

function summaryBlock(n: TreeNode): string {
	const bullets = parseStoredBullets(n.bullets)
		.map((b) => `  - ${b.text}`)
		.join('\n');
	return `[#${n.id}] ${n.title}${n.headline ? ` — ${n.headline}` : ''}${bullets ? `\n${bullets}` : ''}`;
}

/**
 * Build the grounding context: the scope node's summary and its children's summaries (top of the
 * tree), plus the passages FTS5 ranks highest for the question, each labelled with its node id.
 */
export async function buildContext(bookId: number, question: string, scopeNodeId: number | null) {
	const nodes = await prisma.node.findMany({
		where: { bookId },
		select: { id: true, parentId: true, kind: true, title: true, headline: true, bullets: true },
	});
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const kids = new Map<number, TreeNode[]>();
	for (const n of nodes) if (n.parentId !== null) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
	const root = nodes.find((n) => n.parentId === null);
	const scope = (scopeNodeId && byId.get(scopeNodeId)) || root;
	if (!scope) return { context: '', sourceIds: new Set<number>(), scope: null };

	const subtree = new Set<number>();
	const stack = [scope.id];
	while (stack.length) {
		const id = stack.pop()!;
		subtree.add(id);
		for (const c of kids.get(id) ?? []) stack.push(c.id);
	}

	const path: string[] = [];
	for (let p: TreeNode | undefined = scope; p; p = p.parentId ? byId.get(p.parentId) : undefined) {
		if (p.kind !== 'group') path.unshift(p.title);
	}
	const locationOf = (id: number) => {
		const parts: string[] = [];
		for (let p = byId.get(id); p; p = p.parentId ? byId.get(p.parentId) : undefined) {
			if (p.kind !== 'group' && p.kind !== 'book') parts.unshift(p.title);
		}
		return parts.join(' > ');
	};

	const overview = [scope, ...(kids.get(scope.id) ?? [])].filter((n) => n.headline).map(summaryBlock);
	const hits = await searchPassages(bookId, question, 5, scope === root ? undefined : subtree);
	const passages = await prisma.node.findMany({
		where: { id: { in: hits.map((h) => h.nodeId) } },
		select: { id: true, text: true },
	});
	const textById = new Map(passages.map((p) => [p.id, p.text ?? '']));
	const passageBlocks = hits.map(
		(h) => `[#${h.nodeId}] ${locationOf(h.nodeId)}\n"""\n${textById.get(h.nodeId) ?? ''}\n"""`,
	);

	const sourceIds = new Set<number>([
		scope.id,
		...(kids.get(scope.id) ?? []).map((n) => n.id),
		...hits.map((h) => h.nodeId),
	]);
	const context = [
		scope === root ? 'SCOPE: the whole book' : `SCOPE: ${path.join(' > ')}`,
		'',
		'SUMMARIES (top of the outline):',
		overview.join('\n\n') || '(not summarized yet)',
		'',
		'PASSAGES (original text, best keyword matches):',
		passageBlocks.join('\n\n') || '(no matching passages)',
	].join('\n');
	return { context, sourceIds, scope };
}

router.post('/books/:id/chat', async (req, res) => {
	const id = idParam(req);
	const book = id ? await prisma.book.findUnique({ where: { id } }) : null;
	if (!book || !id) return res.status(404).json({ error: 'Book not found' });
	const question = typeof req.body?.question === 'string' ? req.body.question.trim().slice(0, 2000) : '';
	const scopeNodeId = Number.isInteger(req.body?.scopeNodeId) ? (req.body.scopeNodeId as number) : null;
	if (!question) return res.status(400).json({ error: 'Ask a question' });
	if (!llmEnabled()) return res.status(503).json({ error: 'Chat is off: no Strata configured' });
	const h = await health(true);
	if (h.state !== 'ready')
		return res
			.status(503)
			.json({ error: h.state === 'loading' ? 'Strata is loading, try again in a minute' : 'Strata is offline' });

	const history = await prisma.chatMessage.findMany({ where: { bookId: id }, orderBy: { id: 'desc' }, take: 6 });
	const userMsg = await prisma.chatMessage.create({
		data: { bookId: id, role: 'user', content: question, scopeNodeId },
	});

	res.writeHead(200, {
		'Content-Type': 'text/event-stream',
		'Cache-Control': 'no-cache, no-transform',
		Connection: 'keep-alive',
		'X-Accel-Buffering': 'no',
	});
	const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
	send('user', messageDto(userMsg));
	send('status', { state: 'searching' });

	const ac = new AbortController();
	res.on('close', () => ac.abort());
	const keepalive = setInterval(() => res.write(': keepalive\n\n'), 15_000);

	try {
		const { context, sourceIds } = await buildContext(id, question, scopeNodeId);
		const system = [
			`You answer questions about the book "${book.title}"${book.author ? ` by ${book.author}` : ''} for a reader using BittyBook.`,
			'Use only the sources below (outline summaries and original passages). Each source starts with an id like [#123].',
			'Cite the sources you used inline right after the claim they support, exactly in the form [#123]. Never invent ids.',
			"If the sources don't cover the question, say so plainly and suggest where in the book to look.",
			'Be concise: a short paragraph or a few bullets. Markdown is fine.',
			'',
			context,
		].join('\n');
		const messages: ChatMessageIn[] = [
			{ role: 'system', content: system },
			...history
				.reverse()
				.map((m) => ({
					role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const),
					content: m.content,
				})),
			{ role: 'user', content: question },
		];
		send('status', { state: 'waiting' });
		let thinking = false;
		const answer = await stream(
			messages,
			{
				onReasoning: () => {
					if (!thinking) {
						thinking = true;
						send('status', { state: 'thinking' });
					}
				},
				onText: (delta) => send('text', { delta }),
			},
			{ signal: ac.signal, priority: 0 },
		);
		if (ac.signal.aborted) return;
		const valid = await prisma.node.findMany({
			where: { bookId: id, id: { in: citedIds(answer) } },
			select: { id: true },
		});
		const validIds = new Set(valid.map((v) => v.id));
		const citations = citedIds(answer).filter((n) => validIds.has(n) || sourceIds.has(n));
		const saved = await prisma.chatMessage.create({
			data: {
				bookId: id,
				role: 'assistant',
				content: answer.trim(),
				citations: JSON.stringify(citations),
				scopeNodeId,
			},
		});
		send('done', messageDto(saved));
	} catch (err) {
		if (!ac.signal.aborted) send('error', { error: (err as Error).message || 'Something went wrong' });
	} finally {
		clearInterval(keepalive);
		res.end();
	}
});

export default router;
