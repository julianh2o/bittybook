import { describe, expect, it } from 'vitest';
import type { OutlineNode } from '../types/book';
import {
	blockRows,
	buildTree,
	keysBelow,
	parseOpen,
	revealKeys,
	serializeOpen,
	textKey,
	visibleRows,
	crumbLabel,
	formatEta,
} from './outline';

function node(p: Partial<OutlineNode> & { id: number }): OutlineNode {
	return {
		parentId: null,
		ord: 0,
		depth: 0,
		kind: 'chapter',
		title: `Node ${p.id}`,
		headline: null,
		bullets: [],
		status: 'pending',
		error: null,
		wordCount: 100,
		...p,
	};
}

// book(1) -> ch(2), ch(3); ch(2) -> passages 4, 5; ch(3) -> passage 6
const nodes: OutlineNode[] = [
	node({
		id: 1,
		kind: 'book',
		status: 'done',
		headline: 'Book',
		bullets: [
			{ text: 'first chapter', child: 2 },
			{ text: 'more on first', child: 2 },
			{ text: 'second chapter', child: 3 },
		],
	}),
	node({
		id: 2,
		parentId: 1,
		ord: 0,
		depth: 1,
		status: 'done',
		headline: 'Ch 2',
		bullets: [
			{ text: 'p4', child: 4 },
			{ text: 'p5', child: 5 },
		],
	}),
	node({ id: 3, parentId: 1, ord: 1, depth: 1, status: 'pending' }),
	node({
		id: 4,
		parentId: 2,
		ord: 0,
		depth: 2,
		kind: 'passage',
		status: 'done',
		headline: 'Four',
		bullets: [
			{ text: 'a', child: null },
			{ text: 'b', child: null },
		],
	}),
	node({ id: 5, parentId: 2, ord: 1, depth: 2, kind: 'passage', status: 'pending' }),
	node({ id: 6, parentId: 3, ord: 0, depth: 2, kind: 'passage', status: 'pending', title: 'Six' }),
];

describe('outline utils', () => {
	const tree = buildTree(nodes);

	it('builds the tree with ordered children', () => {
		expect(tree.root?.id).toBe(1);
		expect(tree.children.get(2)?.map((n) => n.id)).toEqual([4, 5]);
	});

	it('uses bullets for summarized nodes and child titles while pending', () => {
		expect(blockRows(tree, tree.byId.get(1)!).map((r) => r.target)).toEqual([
			{ type: 'child', childId: 2 },
			{ type: 'child', childId: 2 },
			{ type: 'child', childId: 3 },
		]);
		const pending = blockRows(tree, tree.byId.get(3)!);
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({ fallback: true, text: 'Six', target: { type: 'child', childId: 6 } });
		// a pending passage still offers its original text
		expect(blockRows(tree, tree.byId.get(5)!)[0].target).toEqual({ type: 'text', passageId: 5 });
		// a summarized passage: plain bullets, then one row that opens the raw text
		const p4 = blockRows(tree, tree.byId.get(4)!);
		expect(p4.map((r) => r.target)).toEqual([null, null, { type: 'text', passageId: 4 }]);
		expect(p4[2].key).toBe('4:t');
	});

	it('lists visible rows in screen order, rendering a child after the last bullet that points at it', () => {
		const open = new Set(['2', '4', textKey(4)]);
		const keys = visibleRows(tree, 1, open).map((r) => r.key);
		expect(keys).toEqual(['1:0', '1:1', '2:0', '4:0', '4:1', '4:t', '2:1', '1:2']);
	});

	it('reveals a deep node by opening its whole path', () => {
		expect(revealKeys(tree, 6)).toEqual(['3', '6']);
	});

	it('collects every open key under a node', () => {
		expect(new Set(keysBelow(tree, 2))).toEqual(new Set(['t2', '4', 't4', '5', 't5']));
	});

	it('round-trips the URL open param and ignores junk', () => {
		const s = parseOpen('12,t57,abc,,7');
		expect(Array.from(s)).toEqual(['12', 't57', '7']);
		expect(serializeOpen(s)).toBe('12,t57,7');
	});

	it('labels crumbs and ETAs', () => {
		expect(crumbLabel(node({ id: 9, kind: 'group', title: 'A – B', headline: '**Bold** idea' }))).toBe('Bold idea');
		expect(formatEta(30)).toBe('about a minute');
		expect(formatEta(600)).toBe('about 10 min');
		expect(formatEta(7500)).toBe('about 2 h 5 min');
		expect(formatEta(null)).toBeNull();
	});
});
