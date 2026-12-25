import { parse, HTMLElement, Node as HtmlNode, NodeType } from 'node-html-parser';

/**
 * One block-level piece of book text: a paragraph, heading, quote, list, table or preformatted block.
 * `html` is sanitized (no attributes, whitelisted tags only), `text` is plain with collapsed whitespace.
 */
export interface Block {
	kind: 'heading' | 'para';
	/** Heading level 1-6 for headings */
	level?: number;
	html: string;
	text: string;
	words: number;
	/** Element ids at or inside this block (TOC fragments resolve against these) */
	ids: string[];
}

const VOID = new Set(['br', 'hr', 'img', 'meta', 'link', 'input', 'col', 'area', 'base', 'wbr', 'source', 'param']);
const SKIP = new Set([
	'script',
	'style',
	'head',
	'svg',
	'noscript',
	'nav',
	'title',
	'object',
	'iframe',
	'button',
	'form',
	'math',
]);
const LEAF_BLOCK = new Set([
	'p',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'blockquote',
	'ul',
	'ol',
	'pre',
	'table',
	'dl',
	'figcaption',
]);
const CONTAINER = new Set([
	'body',
	'html',
	'div',
	'section',
	'article',
	'main',
	'header',
	'footer',
	'aside',
	'figure',
	'center',
	'hgroup',
	'details',
	'summary',
]);

/** Inline tags kept in sanitized HTML (value = output tag) */
const INLINE_MAP: Record<string, string> = {
	em: 'em',
	i: 'em',
	cite: 'em',
	u: 'em',
	strong: 'strong',
	b: 'strong',
	sup: 'sup',
	sub: 'sub',
	small: 'small',
	code: 'code',
	br: 'br',
};
/** Block tags kept inside a leaf block (value = output tag) */
const BLOCK_MAP: Record<string, string> = {
	p: 'p',
	blockquote: 'blockquote',
	ul: 'ul',
	ol: 'ol',
	li: 'li',
	pre: 'pre',
	table: 'table',
	thead: 'thead',
	tbody: 'tbody',
	tfoot: 'tfoot',
	tr: 'tr',
	td: 'td',
	th: 'th',
	dl: 'dl',
	dt: 'dt',
	dd: 'dd',
	h1: 'h4',
	h2: 'h4',
	h3: 'h4',
	h4: 'h5',
	h5: 'h5',
	h6: 'h5',
	figcaption: 'p',
	div: 'p',
};
/** Tags whose text ends a line in plain-text output */
const TEXT_BREAK = new Set([
	'p',
	'li',
	'tr',
	'dt',
	'dd',
	'br',
	'div',
	'blockquote',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'pre',
]);

export function escapeHtml(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function countWords(text: string): number {
	const m = text.match(/\S+/g);
	return m ? m.length : 0;
}

export function collapse(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

function tagOf(el: HTMLElement): string {
	const raw = (el.rawTagName || '').toLowerCase();
	const i = raw.indexOf(':');
	return i >= 0 ? raw.slice(i + 1) : raw;
}

function isElement(n: HtmlNode): n is HTMLElement {
	return n.nodeType === NodeType.ELEMENT_NODE;
}

function isFootnoteAside(el: HTMLElement): boolean {
	const t = (el.getAttribute('epub:type') || el.getAttribute('role') || '').toLowerCase();
	return /footnote|endnote|rearnote|doc-footnote|doc-endnote/.test(t);
}

/**
 * XHTML allows `<span/>`; an HTML parser reads that as an open tag and nests the rest of the
 * document inside it. Expand self-closing non-void tags first.
 */
export function expandSelfClosing(xhtml: string): string {
	return xhtml.replace(/<([a-zA-Z][\w:.-]*)(\s[^<>]*?)?\s*\/>/g, (m, tag: string, attrs: string | undefined) => {
		if (VOID.has(tag.toLowerCase())) return m;
		return `<${tag}${attrs || ''}></${tag}>`;
	});
}

export function parseXhtml(xhtml: string): HTMLElement {
	return parse(expandSelfClosing(xhtml.replace(/^\uFEFF/, '')), {
		lowerCaseTagName: false,
		comment: false,
		blockTextElements: { script: false, style: false, noscript: false },
	});
}

/** Sanitized HTML for an element's children (whitelisted tags, no attributes). */
export function sanitizeChildren(el: HTMLElement): string {
	let out = '';
	for (const child of el.childNodes) out += sanitizeNode(child);
	return out;
}

function sanitizeNode(n: HtmlNode): string {
	if (n.nodeType === NodeType.TEXT_NODE) return escapeHtml(n.text);
	if (!isElement(n)) return '';
	const tag = tagOf(n);
	if (SKIP.has(tag) || tag === 'img') return '';
	if (tag === 'aside' && isFootnoteAside(n)) return '';
	if (tag === 'br') return '<br>';
	const inner = sanitizeChildren(n);
	const out = INLINE_MAP[tag] || BLOCK_MAP[tag];
	if (!out) return inner;
	if (!inner.trim() && out !== 'td' && out !== 'th') return inner;
	return `<${out}>${inner}</${out}>`;
}

/** Plain text with line breaks between block-ish elements. */
export function plainText(n: HtmlNode): string {
	if (n.nodeType === NodeType.TEXT_NODE) return n.text;
	if (!isElement(n)) return '';
	const tag = tagOf(n);
	if (SKIP.has(tag) || (tag === 'aside' && isFootnoteAside(n))) return '';
	let s = '';
	for (const c of n.childNodes) s += plainText(c);
	if (TEXT_BREAK.has(tag)) s += '\n';
	else if (tag === 'td' || tag === 'th') s += ' ';
	return s;
}

function collectIds(el: HTMLElement, into: string[]): void {
	const id = el.getAttribute('id');
	if (id) into.push(id);
	const name = tagOf(el) === 'a' ? el.getAttribute('name') : undefined;
	if (name) into.push(name);
	for (const c of el.childNodes) if (isElement(c)) collectIds(c, into);
}

function hasBlockDescendant(el: HTMLElement): boolean {
	for (const c of el.childNodes) {
		if (!isElement(c)) continue;
		const t = tagOf(c);
		if (LEAF_BLOCK.has(t) || CONTAINER.has(t) || t === 'li') return true;
		if (hasBlockDescendant(c)) return true;
	}
	return false;
}

function makeBlock(kind: Block['kind'], html: string, text: string, ids: string[], level?: number): Block | null {
	const t = text
		.split('\n')
		.map((l) => collapse(l))
		.filter(Boolean)
		.join('\n');
	if (!t && !ids.length) return null;
	return { kind, level, html, text: t, words: countWords(t), ids };
}

/**
 * Flatten an XHTML document body into blocks in reading order. Ids on containers are attached
 * to the next block emitted, so a TOC fragment pointing at `<div id="ch3">` lands on its first paragraph.
 */
export function extractBlocks(xhtml: string): Block[] {
	const root = parseXhtml(xhtml);
	const body = findFirst(root, 'body') || root;
	const blocks: Block[] = [];
	let pendingIds: string[] = [];
	let loose: HtmlNode[] = [];

	const emit = (b: Block | null) => {
		if (!b) return;
		b.ids = [...pendingIds, ...b.ids];
		pendingIds = [];
		if (!b.text && !b.ids.length) return;
		blocks.push(b);
	};

	const flushLoose = () => {
		if (!loose.length) return;
		const nodes = loose;
		loose = [];
		const text = nodes.map((n) => plainText(n)).join('');
		if (!collapse(text)) {
			for (const n of nodes) if (isElement(n)) collectIds(n, pendingIds);
			return;
		}
		const html = nodes.map((n) => sanitizeNode(n)).join('');
		const ids: string[] = [];
		for (const n of nodes) if (isElement(n)) collectIds(n, ids);
		emit(makeBlock('para', `<p>${html.trim()}</p>`, text, ids));
	};

	const walk = (el: HTMLElement) => {
		for (const child of el.childNodes) {
			if (!isElement(child)) {
				if (child.nodeType === NodeType.TEXT_NODE) loose.push(child);
				continue;
			}
			const tag = tagOf(child);
			if (SKIP.has(tag) || tag === 'img') continue;
			if (tag === 'aside' && isFootnoteAside(child)) continue;
			if (tag === 'br') {
				loose.push(child);
				continue;
			}
			if (LEAF_BLOCK.has(tag)) {
				flushLoose();
				const ids: string[] = [];
				collectIds(child, ids);
				const text = plainText(child);
				const heading = /^h[1-6]$/.test(tag);
				if (heading) {
					emit(makeBlock('heading', `<h4>${sanitizeChildren(child).trim()}</h4>`, collapse(text), ids, Number(tag[1])));
				} else {
					const out = BLOCK_MAP[tag] || 'p';
					emit(makeBlock('para', `<${out}>${sanitizeChildren(child).trim()}</${out}>`, text, ids));
				}
				continue;
			}
			if (CONTAINER.has(tag) || hasBlockDescendant(child)) {
				flushLoose();
				const id = child.getAttribute('id');
				if (id) pendingIds.push(id);
				walk(child);
				flushLoose();
				continue;
			}
			loose.push(child);
		}
	};

	walk(body);
	flushLoose();
	// Trailing ids with no block after them still need a home for fragment lookups
	if (pendingIds.length && blocks.length) blocks[blocks.length - 1].ids.push(...pendingIds);
	return blocks;
}

/** Depth-first search for the first element with a given (namespace-stripped) tag. */
export function findFirst(el: HTMLElement, tag: string): HTMLElement | null {
	for (const c of el.childNodes) {
		if (!isElement(c)) continue;
		if (tagOf(c) === tag) return c;
		const f = findFirst(c, tag);
		if (f) return f;
	}
	return null;
}

/** All elements with a given (namespace-stripped) tag, in document order. */
export function findAll(el: HTMLElement, tag: string, out: HTMLElement[] = []): HTMLElement[] {
	for (const c of el.childNodes) {
		if (!isElement(c)) continue;
		if (tagOf(c) === tag) out.push(c);
		findAll(c, tag, out);
	}
	return out;
}

/** Direct children with a given tag. */
export function childrenByTag(el: HTMLElement, tag: string): HTMLElement[] {
	return el.childNodes.filter((c): c is HTMLElement => isElement(c) && tagOf(c) === tag);
}

export { tagOf, isElement };

/** Strip tags from a string that may contain escaped HTML (OPF descriptions). */
export function htmlToPlain(s: string): string {
	const root = parse(`<div>${s}</div>`);
	const text = collapse(root.text);
	// descriptions are often double-escaped (&lt;p&gt;): one more pass
	if (/<[a-z][^>]*>/i.test(text)) return collapse(parse(`<div>${text}</div>`).text);
	return text;
}
