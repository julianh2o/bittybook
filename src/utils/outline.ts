import type { Bullet, OutlineNode } from '../types/book';

export interface Tree {
	byId: Map<number, OutlineNode>;
	children: Map<number, OutlineNode[]>;
	root: OutlineNode | null;
}

export function buildTree(nodes: OutlineNode[]): Tree {
	const byId = new Map<number, OutlineNode>();
	const children = new Map<number, OutlineNode[]>();
	let root: OutlineNode | null = null;
	for (const n of nodes) {
		byId.set(n.id, n);
		if (n.parentId === null) root = n;
	}
	for (const n of nodes) {
		if (n.parentId === null) continue;
		const list = children.get(n.parentId) ?? [];
		list.push(n);
		children.set(n.parentId, list);
	}
	children.forEach((list) => list.sort((a, b) => a.ord - b.ord));
	return { byId, children, root };
}

/** Root ... node (inclusive). */
export function ancestors(tree: Tree, id: number): OutlineNode[] {
	const out: OutlineNode[] = [];
	let cur = tree.byId.get(id);
	while (cur) {
		out.unshift(cur);
		cur = cur.parentId !== null ? tree.byId.get(cur.parentId) : undefined;
	}
	return out;
}

/** Open-set keys that reveal a node's block: every node on its path except the root. */
export function revealKeys(tree: Tree, id: number): string[] {
	return ancestors(tree, id)
		.filter((n) => n.parentId !== null)
		.map((n) => String(n.id));
}

export const textKey = (passageId: number) => `t${passageId}`;

export type RowTarget = { type: 'child'; childId: number } | { type: 'text'; passageId: number } | null;

export interface Row {
	key: string;
	/** The node whose block this row belongs to */
	blockId: number;
	index: number;
	text: string;
	/** true when the text is a fallback title (node not summarized yet) */
	fallback: boolean;
	target: RowTarget;
}

/** The "read the passage" row that opens a passage's original text. */
function textRow(node: OutlineNode, index: number): Row {
	return {
		key: `${node.id}:t`,
		blockId: node.id,
		index,
		text: `Read the passage · ${node.wordCount.toLocaleString()} words`,
		fallback: true,
		target: { type: 'text', passageId: node.id },
	};
}

/** The rows shown inside a node's block: its bullets, or child titles while it isn't summarized. */
export function blockRows(tree: Tree, node: OutlineNode): Row[] {
	const kids = tree.children.get(node.id) ?? [];
	if (node.status === 'done' && node.bullets.length) {
		const rows: Row[] = node.bullets.map((b: Bullet, i) => ({
			key: `${node.id}:${i}`,
			blockId: node.id,
			index: i,
			text: b.text,
			fallback: false,
			target:
				node.kind !== 'passage' && b.child !== null && tree.byId.has(b.child)
					? { type: 'child' as const, childId: b.child }
					: null,
		}));
		// a passage's summary ends in one row that opens its original text
		if (node.kind === 'passage') rows.push(textRow(node, rows.length));
		return rows;
	}
	if (node.kind === 'passage') return [textRow(node, 0)];
	return kids.map((c, i) => ({
		key: `${node.id}:c${i}`,
		blockId: node.id,
		index: i,
		text: c.headline || c.title,
		fallback: true,
		target: { type: 'child', childId: c.id },
	}));
}

export function targetKey(t: RowTarget): string | null {
	if (!t) return null;
	return t.type === 'child' ? String(t.childId) : textKey(t.passageId);
}

/**
 * Where an opened target renders: under the LAST row of the block that points at it (bullets for the
 * same child are adjacent, so the detail appears right after that group).
 */
export function renderPoints(rows: Row[]): Map<string, number> {
	const out = new Map<string, number>();
	rows.forEach((r, i) => {
		const k = targetKey(r.target);
		if (k) out.set(k, i);
	});
	return out;
}

/** Every row currently visible, in screen order (keyboard navigation walks this list). */
export function visibleRows(tree: Tree, blockId: number, open: Set<string>): Row[] {
	const node = tree.byId.get(blockId);
	if (!node) return [];
	const rows = blockRows(tree, node);
	const points = renderPoints(rows);
	const out: Row[] = [];
	rows.forEach((r, i) => {
		out.push(r);
		const k = targetKey(r.target);
		if (k && open.has(k) && points.get(k) === i && r.target?.type === 'child') {
			out.push(...visibleRows(tree, r.target.childId, open));
		}
	});
	return out;
}

/** All open keys at or below a node (for "collapse all below"). */
export function keysBelow(tree: Tree, id: number): string[] {
	const out: string[] = [textKey(id)];
	const stack = [...(tree.children.get(id) ?? [])];
	while (stack.length) {
		const n = stack.pop()!;
		out.push(String(n.id), textKey(n.id));
		stack.push(...(tree.children.get(n.id) ?? []));
	}
	return out;
}

/** Short label for breadcrumbs: TOC titles for structural nodes, the headline for groups/passages. */
export function crumbLabel(n: OutlineNode, max = 42): string {
	const base = n.kind === 'group' || (n.kind === 'passage' && n.headline) ? n.headline || n.title : n.title;
	const clean = base.replace(/\*\*/g, '');
	return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

export function parseOpen(param: string | null): Set<string> {
	return new Set((param || '').split(',').filter((s) => /^t?\d+$/.test(s)));
}

export function serializeOpen(open: Set<string>): string {
	return Array.from(open).join(',');
}

export function formatEta(seconds: number | null): string | null {
	if (seconds === null || !Number.isFinite(seconds)) return null;
	if (seconds < 90) return 'about a minute';
	const m = Math.round(seconds / 60);
	if (m < 60) return `about ${m} min`;
	const h = Math.floor(m / 60);
	const rest = m % 60;
	return rest ? `about ${h} h ${rest} min` : `about ${h} h`;
}
