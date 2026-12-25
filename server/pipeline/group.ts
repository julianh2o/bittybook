/**
 * The in-memory book tree, before it is stored. Every node ends up with 3-6 children where possible:
 * wide nodes get intermediate "group" nodes, single-child chains collapse.
 */
export type NodeKind = 'book' | 'part' | 'chapter' | 'section' | 'group' | 'passage';

export interface TNode {
	kind: NodeKind;
	title: string;
	children: TNode[];
	/** passages only */
	html?: string;
	text?: string;
	words: number;
	/** Starts at a natural break (heading / TOC entry): preferred place to split a group */
	brk?: boolean;
}

export const MAX_CHILDREN = 6;
export const MIN_CHILDREN = 3;
export const TARGET_CHILDREN = 5;

export function sumWords(n: TNode): number {
	if (!n.children.length) return n.words;
	n.words = n.children.reduce((s, c) => s + sumWords(c), 0);
	return n.words;
}

/** Collapse single-child chains bottom-up: a node with one child takes over the child's content. */
export function collapseChains(n: TNode): TNode {
	n.children = n.children.map(collapseChains);
	while (n.children.length === 1 && !(n.kind === 'book' && n.children[0].kind === 'passage')) {
		const only = n.children[0];
		n.children = only.children;
		if (only.kind === 'passage') {
			n.kind = 'passage';
			n.html = only.html;
			n.text = only.text;
			n.words = only.words;
		}
	}
	return n;
}

/** Split `count` consecutive items into `groups` sizes, as even as possible. */
function evenSizes(count: number, groups: number): number[] {
	const base = Math.floor(count / groups);
	const extra = count % groups;
	return Array.from({ length: groups }, (_, i) => base + (i < extra ? 1 : 0));
}

/**
 * Choose group boundaries for `children`: even sizes, then nudge each boundary by one onto a natural
 * break when that keeps every group within MIN..MAX.
 */
export function partition(children: TNode[]): TNode[][] {
	const n = children.length;
	const g = Math.ceil(n / TARGET_CHILDREN);
	const sizes = evenSizes(n, g);
	const bounds: number[] = [];
	let acc = 0;
	for (let i = 0; i < sizes.length - 1; i++) {
		acc += sizes[i];
		bounds.push(acc);
	}
	for (let i = 0; i < bounds.length; i++) {
		const b = bounds[i];
		if (children[b]?.brk) continue;
		const prev = i === 0 ? 0 : bounds[i - 1];
		const next = i === bounds.length - 1 ? n : bounds[i + 1];
		for (const cand of [b - 1, b + 1]) {
			if (!children[cand]?.brk) continue;
			const left = cand - prev;
			const right = next - cand;
			if (left >= MIN_CHILDREN && left <= MAX_CHILDREN && right >= MIN_CHILDREN && right <= MAX_CHILDREN) {
				bounds[i] = cand;
				break;
			}
		}
	}
	const out: TNode[][] = [];
	let start = 0;
	for (const b of [...bounds, n]) {
		out.push(children.slice(start, b));
		start = b;
	}
	return out;
}

function shortTitle(t: string, max = 48): string {
	const s = t.replace(/\s*\(cont\.\)$/, '');
	return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

export function groupTitle(items: TNode[]): string {
	const first = shortTitle(items[0].title);
	const last = shortTitle(items[items.length - 1].title);
	return first === last ? first : `${first} – ${last}`;
}

/** Insert intermediate group nodes wherever a node has more than MAX_CHILDREN children. */
export function groupWide(n: TNode): TNode {
	n.children = n.children.map(groupWide);
	while (n.children.length > MAX_CHILDREN) {
		n.children = partition(n.children).map((items) => ({
			kind: 'group' as const,
			title: groupTitle(items),
			children: items,
			words: items.reduce((s, c) => s + c.words, 0),
			brk: items[0].brk,
		}));
	}
	return n;
}

export function shapeTree(root: TNode): TNode {
	sumWords(root);
	collapseChains(root);
	groupWide(root);
	sumWords(root);
	return root;
}

export function treeDepth(n: TNode): number {
	return n.children.length ? 1 + Math.max(...n.children.map(treeDepth)) : 0;
}

export function* walk(n: TNode): Generator<TNode> {
	yield n;
	for (const c of n.children) yield* walk(c);
}
