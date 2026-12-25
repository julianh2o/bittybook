import { Block, collapse } from '../ingest/html';
import { ParsedEpub, TocEntry } from '../ingest/epub';
import { packPassages, PassageOptions, DEFAULT_PASSAGE_OPTIONS, headingBlock } from './passages';
import { NodeKind, shapeTree, TNode } from './group';

/** TOC titles that are publishing boilerplate, not book content (dropped with their subtree). */
const BOILERPLATE =
	/^(cover|front ?cover|back ?cover|title( page)?|half[- ]?title|copyright( page)?|(table of )?contents|toc|dedication|also by\b.*|other (books|titles)\b.*|books by\b.*|praise for\b.*|about the publisher|eula|end ?user licen[cs]e.*|.*project gutenberg.*|.*\blicen[cs]e\b.*|index|notes?|end ?notes|foot ?notes|acknowledg(e)?ments?|bibliography|references|works cited|landmarks|list of (illustrations|figures|tables|maps)|series page|newsletter.*|sign up.*)$/i;

const GUTENBERG_START = /\*\*\*\s*START OF (THE|THIS) PROJECT GUTENBERG/i;
const GUTENBERG_END = /\*\*\*\s*END OF (THE|THIS) PROJECT GUTENBERG/i;

/** Leading top-level entries shorter than this (title pages, epigraphs) are front matter. */
const FRONT_MATTER_WORDS = 150;
/** A TOC entry's own text before its first child becomes an intro passage when at least this long. */
const INTRO_MIN_WORDS = 80;

export function isBoilerplate(title: string): boolean {
	return BOILERPLATE.test(collapse(title).replace(/[.:]+$/, ''));
}

function norm(s: string): string {
	return s
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
}

function sameTitle(a: string, b: string): boolean {
	const x = norm(a);
	const y = norm(b);
	return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

interface Flat {
	block: Block;
	file: string;
}

interface Located {
	entry: TocEntry;
	pos: number | undefined;
}

export interface OutlineResult {
	root: TNode;
	passages: number;
	dropped: string[];
}

function wordsOf(n: TNode): number {
	return n.children.length ? n.children.reduce((s, c) => s + wordsOf(c), 0) : n.words;
}

/** Build the shaped book tree (book > parts/chapters > ... > passages) from a parsed EPUB. */
export function buildOutline(epub: ParsedEpub, opts: PassageOptions = DEFAULT_PASSAGE_OPTIONS): OutlineResult {
	// 1. one flat run of blocks across the spine, minus Project Gutenberg header/footer
	const flat: Flat[] = epub.spine.flatMap((d) => d.blocks.map((block) => ({ block, file: d.file })));
	const startIdx = flat.findIndex((f) => GUTENBERG_START.test(f.block.text));
	const endIdx = flat.findIndex((f) => GUTENBERG_END.test(f.block.text));
	const masked = new Set<number>();
	if (startIdx >= 0) for (let i = 0; i <= startIdx; i++) masked.add(i);
	if (endIdx >= 0) for (let i = endIdx; i < flat.length; i++) masked.add(i);

	const fileFirst = new Map<string, number>();
	const idIndex = new Map<string, number>();
	flat.forEach((f, i) => {
		if (!fileFirst.has(f.file)) fileFirst.set(f.file, i);
		for (const id of f.block.ids) {
			const key = `${f.file}#${id}`;
			if (!idIndex.has(key)) idIndex.set(key, i);
		}
	});

	// 2. place every TOC entry in the block run
	const dropped: string[] = [];
	let toc = epub.toc;
	if (!toc.length || !toc.some((e) => fileFirst.has(e.file))) {
		// No usable TOC: one entry per spine document, titled by its first heading
		toc = epub.spine
			.filter((d) => d.blocks.some((b) => b.text))
			.map((d, i) => ({
				title: d.blocks.find((b) => b.kind === 'heading')?.text || `Section ${i + 1}`,
				file: d.file,
				children: [],
			}));
	}
	const located: Located[] = [];
	const visit = (entries: TocEntry[]) => {
		for (const e of entries) {
			const pos = e.frag ? (idIndex.get(`${e.file}#${e.frag}`) ?? fileFirst.get(e.file)) : fileFirst.get(e.file);
			located.push({ entry: e, pos });
			visit(e.children);
		}
	};
	visit(toc);
	const positions = [...new Set(located.map((l) => l.pos).filter((p): p is number => p !== undefined))].sort(
		(a, b) => a - b,
	);
	const owner = new Map<number, TocEntry>(); // last entry (in TOC order) at a position owns its text
	for (const l of located) if (l.pos !== undefined) owner.set(l.pos, l.entry);
	const range = new Map<TocEntry, [number, number]>();
	positions.forEach((p, i) => {
		range.set(owner.get(p)!, [p, i + 1 < positions.length ? positions[i + 1] : flat.length]);
	});

	// 3. TOC entries -> nodes with passages
	const ownBlocks = (e: TocEntry): Block[] => {
		const r = range.get(e);
		let own: Block[] = [];
		if (r) {
			for (let i = r[0]; i < r[1]; i++) if (!masked.has(i)) own.push(flat[i].block);
		}
		// the entry's own title heading is shown as the node title, not repeated in the text
		const firstText = own.findIndex((b) => b.text);
		if (firstText >= 0 && own[firstText].kind === 'heading' && sameTitle(own[firstText].text, e.title)) {
			own = own.slice(firstText + 1);
		}
		return own;
	};
	const wordsIn = (blocks: Block[]) => blocks.reduce((s, b) => s + (b.kind === 'para' ? b.words : 0), 0);

	const build = (e: TocEntry): TNode | null => {
		if (isBoilerplate(e.title)) {
			dropped.push(e.title);
			return null;
		}
		let own = ownBlocks(e);
		let subEntries = e.children;
		// Sub-sections that are all TOC leaves and short on average are packed as one run, with their
		// titles as headings (preferred cut points), so passages don't shrink to one subsection each.
		const kept = subEntries.filter((c) => {
			if (!isBoilerplate(c.title)) return true;
			dropped.push(c.title);
			return false;
		});
		subEntries = kept;
		if (kept.length && kept.every((c) => !c.children.length)) {
			const runs = kept.map((c) => ownBlocks(c));
			const avg = runs.reduce((s, r) => s + wordsIn(r), 0) / runs.length;
			if (avg < opts.max) {
				own = [
					...own,
					...kept.flatMap((c, i) => (runs[i].some((b) => b.text) ? [headingBlock(c.title), ...runs[i]] : [])),
				];
				subEntries = [];
			}
		}
		const children = subEntries.map(build).filter((c): c is TNode => c !== null);
		const packed = packPassages(own, opts);
		const ownWords = packed.reduce((s, p) => s + p.words, 0);
		const passageNodes: TNode[] = packed.map((p, i) => ({
			kind: 'passage' as const,
			title: p.title || (i === 0 ? e.title : `${e.title} (cont.)`),
			children: [],
			html: p.html,
			text: p.text,
			words: p.words,
			brk: p.brk || i === 0,
		}));
		let kids: TNode[];
		if (children.length) kids = ownWords >= INTRO_MIN_WORDS ? [...passageNodes, ...children] : children;
		else kids = passageNodes;
		if (!kids.length) return null;
		return { kind: 'chapter', title: collapse(e.title), children: kids, words: 0, brk: true };
	};
	let top = toc.map(build).filter((c): c is TNode => c !== null);

	// 4. leading scraps (title pages, epigraphs) are front matter
	while (top.length > 1 && wordsOf(top[0]) < FRONT_MATTER_WORDS) {
		dropped.push(top[0].title);
		top = top.slice(1);
	}

	const root: TNode = { kind: 'book', title: epub.title, children: top, words: 0 };
	assignKinds(root);
	shapeTree(root);
	let passages = 0;
	const count = (n: TNode) => {
		if (n.kind === 'passage') passages++;
		n.children.forEach(count);
	};
	count(root);
	return { root, passages, dropped };
}

/** TOC height of a node: how many levels of TOC (non-passage) nodes sit below it. */
function tocHeight(n: TNode): number {
	const tocKids = n.children.filter((c) => c.kind !== 'passage');
	return tocKids.length ? 1 + Math.max(...tocKids.map(tocHeight)) : 0;
}

function assignKinds(n: TNode, parent: NodeKind | null = null): void {
	if (n.kind !== 'book' && n.kind !== 'passage') {
		const h = tocHeight(n);
		const top = parent === 'book' || parent === 'part';
		if (top && (h >= 2 || (h === 1 && parent === 'book' && PART_TITLE.test(n.title)))) n.kind = 'part';
		else if (top) n.kind = 'chapter';
		else n.kind = 'section';
	}
	for (const c of n.children) assignKinds(c, n.kind);
}

const PART_TITLE = /^(part|section|book|volume|act)\b/i;
