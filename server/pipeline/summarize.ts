import { prisma } from '../db';
import { complete, ChatMessageIn } from '../llm';

/** One stored summary bullet: `child` is the node id it summarizes (null for passage bullets). */
export interface StoredBullet {
	text: string;
	child: number | null;
}

export interface ParsedSummary {
	headline: string;
	/** `child` here is the 1-based index into the children list (null for passages) */
	bullets: { text: string; child: number | null }[];
	blurb: string | null;
}

export class SummaryFormatError extends Error {}

const SYSTEM = [
	'You write summaries for BittyBook, a reader where every summary bullet expands into the more detailed text it came from.',
	'Write plain, specific statements of what the text actually says: claims, arguments, events, examples, advice, names and numbers.',
	'Never write meta descriptions like "the author discusses" or "this section covers". Use **bold** sparingly for key terms.',
	'Reply with one JSON object only: no markdown fences, no commentary.',
].join(' ');

export interface ChildSummary {
	title: string;
	headline: string | null;
	bullets: StoredBullet[];
}

function bookLine(title: string, author: string | null): string {
	return author ? `Book: "${title}" by ${author}` : `Book: "${title}"`;
}

export function passagePrompt(
	book: { title: string; author: string | null },
	location: string,
	text: string,
	words: number,
): string {
	const count = words < 250 ? '2-3 bullets' : '3-6 bullets';
	return [
		bookLine(book.title, book.author),
		`Location: ${location}`,
		'',
		'Summarize this passage.',
		'Return JSON: {"headline": "...", "bullets": ["...", "..."]}',
		'- headline: one line, at most 14 words, the main point of the passage.',
		`- bullets: ${count}, each one sentence of at most 30 words, in the order the passage presents them.`,
		'',
		'Passage:',
		'"""',
		text,
		'"""',
	].join('\n');
}

export function parentPrompt(
	book: { title: string; author: string | null },
	location: string,
	nodeTitle: string,
	children: ChildSummary[],
	isRoot: boolean,
): string {
	const n = children.length;
	const parts = children
		.map((c, i) => {
			const bullets = c.bullets.map((b) => `- ${b.text}`).join('\n');
			return `[${i + 1}] ${c.title}\nHeadline: ${c.headline ?? ''}\n${bullets}`;
		})
		.join('\n\n');
	const shape = isRoot
		? '{"headline": "...", "blurb": "...", "bullets": [{"text": "...", "child": 1}, ...]}'
		: '{"headline": "...", "bullets": [{"text": "...", "child": 1}, ...]}';
	const lines = [
		bookLine(book.title, book.author),
		`Location: ${location}`,
		'',
		`Below are summaries of the ${n} consecutive parts of ${isRoot ? 'the whole book' : `"${nodeTitle}"`}, numbered in reading order.`,
		'',
		parts,
		'',
		`Write the summary of ${isRoot ? 'the whole book' : `all of "${nodeTitle}"`}.`,
		`Return JSON: ${shape}`,
		'- headline: one line, at most 14 words.',
	];
	if (isRoot) {
		lines.push(
			'- blurb: one paragraph of 3-5 sentences: what the book is, its central argument or story, and who would get the most out of it.',
		);
		lines.push(`- bullets: 5-7 bullets that together cover the whole book.`);
	} else {
		lines.push(`- bullets: ${n <= 3 ? '3-5' : '3-7'} bullets that together cover every part.`);
	}
	lines.push(
		`- Each bullet summarizes one part, and "child" is that part's number (1-${n}). Every part from 1 to ${n} must be the child of at least one bullet; a long or rich part may get two.`,
		'- Keep bullets in reading order, one sentence each, at most 30 words.',
	);
	return lines.join('\n');
}

function extractJson(content: string): unknown {
	const s = content.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
	const start = s.indexOf('{');
	const end = s.lastIndexOf('}');
	if (start < 0 || end <= start) throw new SummaryFormatError('no JSON object found');
	try {
		return JSON.parse(s.slice(start, end + 1));
	} catch (err) {
		throw new SummaryFormatError(`invalid JSON (${(err as Error).message})`);
	}
}

function cleanText(v: unknown, max: number): string {
	if (typeof v !== 'string') return '';
	const t = v.replace(/\s+/g, ' ').trim();
	return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/**
 * Validate a model reply. For parents (`childCount` > 0), every bullet gets a valid 1-based child
 * index, uncovered children get a bullet from their own headline, and bullets are put in reading order.
 */
export function parseSummary(
	content: string,
	childCount: number,
	isRoot: boolean,
	childHeadlines: string[] = [],
): ParsedSummary {
	const raw = extractJson(content) as Record<string, unknown>;
	if (!raw || typeof raw !== 'object') throw new SummaryFormatError('reply is not a JSON object');
	const headline = cleanText(raw.headline, 200);
	if (!headline) throw new SummaryFormatError('"headline" is missing or empty');
	if (!Array.isArray(raw.bullets)) throw new SummaryFormatError('"bullets" must be an array');

	let bullets: { text: string; child: number | null }[] = raw.bullets
		.map((b): { text: string; child: number | null } => {
			if (typeof b === 'string') return { text: cleanText(b, 400), child: null };
			if (b && typeof b === 'object') {
				const o = b as Record<string, unknown>;
				const m = String(o.child ?? o.part ?? '').match(/\d+/);
				const idx = m ? parseInt(m[0], 10) : NaN;
				return { text: cleanText(o.text ?? o.bullet, 400), child: Number.isFinite(idx) ? idx : null };
			}
			return { text: '', child: null };
		})
		.filter((b) => b.text);
	if (!bullets.length) throw new SummaryFormatError('"bullets" is empty');
	bullets = bullets.slice(0, 9);

	if (childCount > 0) {
		// invalid/missing child -> the previous bullet's child (or 1)
		let last = 1;
		bullets = bullets.map((b) => {
			const ok = b.child !== null && b.child >= 1 && b.child <= childCount;
			const child = ok ? (b.child as number) : last;
			last = child;
			return { text: b.text, child };
		});
		const covered = new Set(bullets.map((b) => b.child));
		for (let i = 1; i <= childCount; i++) {
			if (!covered.has(i)) bullets.push({ text: childHeadlines[i - 1] || `Part ${i}`, child: i });
		}
		bullets = bullets
			.map((b, i) => ({ ...b, i }))
			.sort((a, b) => (a.child as number) - (b.child as number) || a.i - b.i);
		bullets = bullets.map(({ text, child }) => ({ text, child }));
	} else {
		bullets = bullets.map((b) => ({ text: b.text, child: null }));
	}

	const blurb = isRoot ? cleanText(raw.blurb, 1500) || null : null;
	return { headline, bullets, blurb };
}

async function locationOf(nodeId: number): Promise<string[]> {
	const titles: string[] = [];
	let cur = await prisma.node.findUnique({
		where: { id: nodeId },
		select: { parentId: true, title: true, kind: true },
	});
	while (cur) {
		if (cur.kind !== 'book' && cur.kind !== 'group') titles.unshift(cur.title);
		if (!cur.parentId) break;
		cur = await prisma.node.findUnique({
			where: { id: cur.parentId },
			select: { parentId: true, title: true, kind: true },
		});
	}
	return titles;
}

export function parseStoredBullets(json: string | null): StoredBullet[] {
	if (!json) return [];
	try {
		const v = JSON.parse(json);
		return Array.isArray(v) ? (v as StoredBullet[]) : [];
	} catch {
		return [];
	}
}

/** Ask Strata, validate, one repair round on a bad reply. */
async function askForSummary(
	prompt: string,
	parse: (c: string) => ParsedSummary,
	maxTokens: number,
	signal?: AbortSignal,
): Promise<ParsedSummary> {
	const messages: ChatMessageIn[] = [
		{ role: 'system', content: SYSTEM },
		{ role: 'user', content: prompt },
	];
	const first = await complete(messages, { maxTokens, signal, priority: 10 });
	try {
		return parse(first.content);
	} catch (err) {
		if (!(err instanceof SummaryFormatError)) throw err;
		const repair = await complete(
			[
				...messages,
				{ role: 'assistant', content: first.content },
				{
					role: 'user',
					content: `That reply was not usable: ${err.message}. Reply again with only the JSON object in the required shape.`,
				},
			],
			{ maxTokens, signal, priority: 10 },
		);
		return parse(repair.content);
	}
}

/** Summarize one node (its children must all be done) and store the result. */
export async function summarizeNode(nodeId: number, signal?: AbortSignal): Promise<void> {
	const node = await prisma.node.findUnique({ where: { id: nodeId }, include: { book: true } });
	if (!node) throw new Error(`node ${nodeId} not found`);
	const book = { title: node.book.title, author: node.book.author };
	const location = (await locationOf(nodeId)).join(' > ') || node.book.title;

	if (node.kind === 'passage') {
		const prompt = passagePrompt(book, location, node.text ?? '', node.wordCount);
		const s = await askForSummary(prompt, (c) => parseSummary(c, 0, false), 2000, signal);
		await prisma.node.update({
			where: { id: nodeId },
			data: {
				headline: s.headline,
				bullets: JSON.stringify(s.bullets.map((b) => ({ text: b.text, child: null }))),
				status: 'done',
				error: null,
			},
		});
		return;
	}

	const children = await prisma.node.findMany({
		where: { parentId: nodeId },
		orderBy: { ord: 'asc' },
		select: { id: true, title: true, headline: true, bullets: true, status: true },
	});
	if (children.some((c) => c.status !== 'done')) throw new Error('children are not summarized yet');
	const isRoot = node.kind === 'book';
	const childSummaries: ChildSummary[] = children.map((c) => ({
		title: c.title,
		headline: c.headline,
		bullets: parseStoredBullets(c.bullets),
	}));
	const prompt = parentPrompt(book, location, node.title, childSummaries, isRoot);
	const s = await askForSummary(
		prompt,
		(c) =>
			parseSummary(
				c,
				children.length,
				isRoot,
				children.map((ch) => ch.headline || ch.title),
			),
		isRoot ? 3000 : 2000,
		signal,
	);
	const stored: StoredBullet[] = s.bullets.map((b) => ({ text: b.text, child: children[(b.child as number) - 1].id }));
	await prisma.node.update({
		where: { id: nodeId },
		data: { headline: s.headline, bullets: JSON.stringify(stored), status: 'done', error: null },
	});
	if (isRoot) await prisma.book.update({ where: { id: node.bookId }, data: { blurb: s.blurb || s.headline } });
}
