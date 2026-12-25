import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { parseEpub } from '../ingest/epub';
import { extractBlocks, expandSelfClosing } from '../ingest/html';
import { buildOutline, isBoilerplate } from './outline';
import { packPassages } from './passages';
import { collapseChains, groupWide, partition, TNode, treeDepth, walk } from './group';

const FIXTURE = path.join(__dirname, '..', 'test', 'fixtures', 'art-of-war.epub');
/** Optional real-world book (copyrighted, so not in the repo): BITTYBOOK_TEST_EPUB=/path/to/Wealth of Wisdom.epub */
const EXTRA = process.env.BITTYBOOK_TEST_EPUB;

function para(words: number, id?: string) {
	const text = Array.from({ length: words }, (_, i) => `w${i}`).join(' ');
	return { kind: 'para' as const, html: `<p>${text}</p>`, text, words, ids: id ? [id] : [] };
}
function heading(text: string) {
	return { kind: 'heading' as const, level: 2, html: `<h4>${text}</h4>`, text, words: text.split(' ').length, ids: [] };
}
function leaf(title: string, words = 100, brk = false): TNode {
	return { kind: 'passage', title, children: [], words, text: title, html: '', brk };
}

/** Structural checks every shaped tree must pass. */
function checkShape(root: TNode) {
	for (const n of walk(root)) {
		expect(n.children.length).toBeLessThanOrEqual(6);
		if (n.kind === 'passage') {
			expect(n.children).toHaveLength(0);
			expect(n.text && n.text.length > 0).toBe(true);
		} else {
			expect(n.children.length).toBeGreaterThan(0);
			// single-child chains are collapsed (the book root may keep one passage)
			if (n.kind !== 'book') expect(n.children.length).toBeGreaterThan(1);
		}
	}
}

describe('html blocks', () => {
	it('expands XHTML self-closing tags so they do not swallow the document', () => {
		expect(expandSelfClosing('<span id="a"/><p>x</p><br/>')).toBe('<span id="a"></span><p>x</p><br/>');
		const blocks = extractBlocks(
			'<html><body><section><span id="s1"/><h2 id="h">Title</h2><p>One <i>two</i></p></section></body></html>',
		);
		expect(blocks.map((b) => b.kind)).toEqual(['heading', 'para']);
		expect(blocks[0].ids).toEqual(expect.arrayContaining(['s1', 'h']));
		expect(blocks[1].html).toBe('<p>One <em>two</em></p>');
	});

	it('sanitizes: no attributes, no scripts, images and links unwrapped', () => {
		const [b] = extractBlocks(
			'<body><p class="x" onclick="evil()">Hi <a href="#n1"><sup>1</sup></a><img src="a.png"/><script>alert(1)</script></p></body>',
		);
		expect(b.html).toBe('<p>Hi <sup>1</sup></p>');
	});
});

describe('passages', () => {
	it('packs whole paragraphs into ~600-900 word passages', () => {
		const blocks = Array.from({ length: 20 }, () => para(150));
		const ps = packPassages(blocks);
		expect(ps.reduce((s, p) => s + p.words, 0)).toBe(3000);
		for (const p of ps) expect(p.words).toBeGreaterThanOrEqual(300);
		for (const p of ps) expect(p.words).toBeLessThanOrEqual(900);
	});

	it('cuts at headings once a passage has enough words, folds tiny sections forward', () => {
		const ps = packPassages([heading('A'), para(400), heading('B'), para(60), heading('C'), para(500)]);
		expect(ps.map((p) => p.title)).toEqual(['A', 'B']);
		expect(ps[1].html).toContain('<h4>C</h4>');
		expect(ps[0].brk && ps[1].brk).toBe(true);
	});

	it('splits a giant paragraph at sentences', () => {
		const text = Array.from({ length: 300 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
		const ps = packPassages([{ kind: 'para', html: '', text, words: 1500, ids: [] }]);
		expect(ps.length).toBeGreaterThan(1);
		for (const p of ps) expect(p.words).toBeLessThanOrEqual(1000);
	});
});

describe('adaptive grouping', () => {
	it('groups wide nodes into 3-6 children, preferring natural breaks', () => {
		const kids = Array.from({ length: 13 }, (_, i) => leaf(`p${i}`, 100, i === 5));
		const groups = partition(kids);
		expect(groups.length).toBe(3);
		for (const g of groups) {
			expect(g.length).toBeGreaterThanOrEqual(3);
			expect(g.length).toBeLessThanOrEqual(6);
		}
		// the boundary moved onto the heading-started passage p5
		expect(groups[1][0].title).toBe('p5');
	});

	it('adds levels for very wide nodes and collapses single-child chains', () => {
		const wide: TNode = {
			kind: 'chapter',
			title: 'wide',
			words: 0,
			children: Array.from({ length: 80 }, (_, i) => leaf(`p${i}`)),
		};
		groupWide(wide);
		expect(wide.children.length).toBeLessThanOrEqual(6);
		expect(treeDepth(wide)).toBe(3);
		const chain: TNode = {
			kind: 'chapter',
			title: 'outer',
			words: 0,
			children: [{ kind: 'section', title: 'inner', words: 0, children: [leaf('only')] }],
		};
		collapseChains(chain);
		expect(chain.kind).toBe('passage');
		expect(chain.title).toBe('outer');
	});

	it('recognises boilerplate TOC titles', () => {
		for (const t of [
			'Copyright',
			'Contents',
			'Table of Contents',
			'Index',
			'Notes',
			'THE FULL PROJECT GUTENBERG™ LICENSE',
			'Also by Jane Doe',
			'Cover',
		]) {
			expect(isBoilerplate(t)).toBe(true);
		}
		for (const t of ['Chapter 1: The Notes of a Native Son', 'Introduction', 'Laying Plans'])
			expect(isBoilerplate(t)).toBe(false);
	});
});

describe('Art of War fixture (public domain EPUB 3)', () => {
	const epub = parseEpub(fs.readFileSync(FIXTURE));

	it('reads OPF metadata and the cover', () => {
		expect(epub.title).toBe('The Art of War');
		expect(epub.author).toBe('Sunzi, active 6th century B.C.');
		expect(epub.cover?.mediaType).toBe('image/jpeg');
		expect(epub.toc.length).toBeGreaterThan(20);
	});

	it('builds a drillable tree without Gutenberg boilerplate', () => {
		const { root, passages, dropped } = buildOutline(epub);
		checkShape(root);
		expect(passages).toBeGreaterThan(50);
		expect(treeDepth(root)).toBeGreaterThanOrEqual(3);
		expect(treeDepth(root)).toBeLessThanOrEqual(6);
		expect(dropped).toEqual(expect.arrayContaining(['Contents', 'THE FULL PROJECT GUTENBERG™ LICENSE']));
		const allText = [...walk(root)].map((n) => n.text ?? '').join('\n');
		expect(allText).not.toMatch(/Project Gutenberg License/i);
		expect(allText).toContain('All warfare is based on deception');
		// the thirteen chapters all survive, in order
		const chapters = [...walk(root)]
			.filter((n) => /^Chapter [IVX]+\./.test(n.title) && n.kind !== 'passage')
			.map((n) => n.title);
		expect(chapters[0]).toMatch(/^Chapter I\. LAYING PLANS/);
		expect(chapters[chapters.length - 1]).toMatch(/^Chapter XIII/);
		const sizes = [...walk(root)].filter((n) => n.kind === 'passage').map((n) => n.words);
		const median = sizes.sort((a, b) => a - b)[Math.floor(sizes.length / 2)];
		expect(median).toBeGreaterThan(600);
		expect(median).toBeLessThanOrEqual(900);
	});

	it('rejects files that are not EPUBs', () => {
		expect(() => parseEpub(new Uint8Array([1, 2, 3, 4]))).toThrow(/Not a valid EPUB/);
	});
});

describe.skipIf(!EXTRA || !fs.existsSync(EXTRA))('extra real-world EPUB (BITTYBOOK_TEST_EPUB)', () => {
	it('builds a sane tree', () => {
		const epub = parseEpub(fs.readFileSync(EXTRA as string));
		const { root, passages } = buildOutline(epub);
		checkShape(root);
		expect(passages).toBeGreaterThan(10);
		expect(treeDepth(root)).toBeLessThanOrEqual(7);
		const sizes = [...walk(root)].filter((n) => n.kind === 'passage').map((n) => n.words);
		expect(Math.max(...sizes)).toBeLessThan(1600);
	});
});
