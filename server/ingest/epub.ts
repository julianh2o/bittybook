import path from 'path';
import { unzipSync } from 'fflate';
import { HTMLElement } from 'node-html-parser';
import {
	Block,
	childrenByTag,
	collapse,
	extractBlocks,
	findAll,
	findFirst,
	htmlToPlain,
	parseXhtml,
	tagOf,
	isElement,
} from './html';

export interface TocEntry {
	title: string;
	/** Zip path of the content document */
	file: string;
	/** Fragment id inside the document, if any */
	frag?: string;
	children: TocEntry[];
}

export interface EpubCover {
	data: Uint8Array;
	ext: string;
	mediaType: string;
}

export interface SpineDoc {
	file: string;
	blocks: Block[];
}

export interface ParsedEpub {
	title: string;
	author: string | null;
	description: string | null;
	cover: EpubCover | null;
	toc: TocEntry[];
	spine: SpineDoc[];
}

const decoder = new TextDecoder('utf-8');

function readText(files: Record<string, Uint8Array>, name: string): string | null {
	const data = files[name] ?? files[decodeURIComponent(name)];
	if (!data) return null;
	return decoder.decode(data).replace(/^\uFEFF/, '');
}

function resolveHref(baseFile: string, href: string): { file: string; frag?: string } {
	const [p, frag] = href.split('#');
	const dir = path.posix.dirname(baseFile);
	const file = p ? path.posix.normalize(path.posix.join(dir === '.' ? '' : dir, decodeURIComponent(p))) : baseFile;
	return { file: file.replace(/^\.\//, ''), frag: frag ? decodeURIComponent(frag) : undefined };
}

function textOf(el: HTMLElement | null): string {
	return el ? collapse(el.text) : '';
}

export class EpubError extends Error {}

/** Unzip and parse an EPUB: metadata, cover, TOC tree and the spine as text blocks. */
export function parseEpub(buf: Uint8Array): ParsedEpub {
	let files: Record<string, Uint8Array>;
	try {
		files = unzipSync(buf);
	} catch {
		throw new EpubError('Not a valid EPUB (the zip could not be read)');
	}

	const container = readText(files, 'META-INF/container.xml');
	if (!container) throw new EpubError('Not a valid EPUB (META-INF/container.xml is missing)');
	const rootfile = findFirst(parseXhtml(container), 'rootfile');
	const opfPath = rootfile?.getAttribute('full-path');
	const opfText = opfPath ? readText(files, opfPath) : null;
	if (!opfPath || !opfText) throw new EpubError('Not a valid EPUB (package document not found)');
	// <meta> is a void element to an HTML parser, which would lose OPF <meta>text</meta> refinements
	const opf = parseXhtml(opfText.replace(/<(\/?)meta\b/g, '<$1x-meta'));
	const metas = () => findAll(metadata, 'x-meta');

	// ---- metadata
	const metadata = findFirst(opf, 'metadata') || opf;
	const titles = findAll(metadata, 'title');
	const mainTitle =
		titles.find((t) => {
			const id = t.getAttribute('id');
			return id && metas().some((m) => m.getAttribute('refines') === `#${id}` && textOf(m) === 'main');
		}) || titles[0];
	const title = textOf(mainTitle) || 'Untitled';

	const creators = findAll(metadata, 'creator');
	const authors = creators
		.filter((c) => {
			const role = c.getAttribute('opf:role') || c.getAttribute('role');
			if (role) return role === 'aut';
			const id = c.getAttribute('id');
			if (!id) return true;
			const refined = metas().find(
				(m) => m.getAttribute('refines') === `#${id}` && m.getAttribute('property') === 'role',
			);
			return !refined || textOf(refined) === 'aut';
		})
		.map((c) => {
			const name = textOf(c);
			// "active 6th century B.C. Sunzi": a display name that starts lowercase reads better as file-as
			if (!/^[a-z]/.test(name)) return name;
			const id = c.getAttribute('id');
			const fileAs =
				c.getAttribute('opf:file-as') ||
				(id
					? textOf(
							metas().find((m) => m.getAttribute('refines') === `#${id}` && m.getAttribute('property') === 'file-as') ??
								null,
						)
					: '');
			return fileAs || name;
		})
		.filter(Boolean);
	const author = authors.length ? authors.join(', ') : null;

	const descEl = findFirst(metadata, 'description');
	const description = descEl ? htmlToPlain(descEl.innerHTML) || null : null;

	// ---- manifest + spine
	interface Item {
		id: string;
		file: string;
		mediaType: string;
		properties: string;
	}
	const manifest = new Map<string, Item>();
	for (const it of findAll(opf, 'item')) {
		const id = it.getAttribute('id');
		const href = it.getAttribute('href');
		if (!id || !href) continue;
		manifest.set(id, {
			id,
			file: resolveHref(opfPath, href).file,
			mediaType: it.getAttribute('media-type') || '',
			properties: it.getAttribute('properties') || '',
		});
	}
	const spineEl = findFirst(opf, 'spine');
	const spineItems: Item[] = [];
	for (const ref of spineEl ? findAll(spineEl, 'itemref') : []) {
		if (ref.getAttribute('linear') === 'no') continue;
		const item = manifest.get(ref.getAttribute('idref') || '');
		if (item && /html|xml/.test(item.mediaType)) spineItems.push(item);
	}
	if (!spineItems.length) throw new EpubError('This EPUB has no readable chapters');

	// ---- cover
	let coverItem = [...manifest.values()].find((i) => /\bcover-image\b/.test(i.properties));
	if (!coverItem) {
		const metaCover = metas().find((m) => m.getAttribute('name') === 'cover');
		const cid = metaCover?.getAttribute('content');
		if (cid) coverItem = manifest.get(cid);
	}
	if (!coverItem)
		coverItem = [...manifest.values()].find((i) => i.mediaType.startsWith('image/') && /cover/i.test(i.id + i.file));
	let cover: EpubCover | null = null;
	if (coverItem && coverItem.mediaType.startsWith('image/') && files[coverItem.file]) {
		const ext = (path.posix.extname(coverItem.file) || '.jpg').toLowerCase();
		cover = { data: files[coverItem.file], ext, mediaType: coverItem.mediaType };
	}

	// ---- TOC: EPUB 3 nav first, then NCX
	let toc: TocEntry[] = [];
	const navItem = [...manifest.values()].find((i) => /\bnav\b/.test(i.properties));
	const navText = navItem ? readText(files, navItem.file) : null;
	if (navItem && navText) toc = parseNav(navText, navItem.file);
	if (!toc.length) {
		const ncxId = spineEl?.getAttribute('toc');
		const ncxItem =
			(ncxId && manifest.get(ncxId)) || [...manifest.values()].find((i) => i.mediaType === 'application/x-dtbncx+xml');
		const ncxText = ncxItem ? readText(files, ncxItem.file) : null;
		if (ncxItem && ncxText) toc = parseNcx(ncxText, ncxItem.file);
	}

	// ---- spine documents as blocks (skip the nav document itself)
	const spine: SpineDoc[] = [];
	for (const item of spineItems) {
		if (navItem && item.file === navItem.file) continue;
		const text = readText(files, item.file);
		if (!text) continue;
		spine.push({ file: item.file, blocks: extractBlocks(text) });
	}

	return { title, author, description, cover, toc, spine };
}

function parseNav(xhtml: string, navFile: string): TocEntry[] {
	const root = parseXhtml(xhtml);
	const navs = findAll(root, 'nav');
	const nav = navs.find((n) => (n.getAttribute('epub:type') || '').includes('toc')) || navs[0];
	if (!nav) return [];
	const ol = findFirst(nav, 'ol');
	return ol ? parseNavList(ol, navFile) : [];
}

function parseNavList(ol: HTMLElement, navFile: string): TocEntry[] {
	const out: TocEntry[] = [];
	for (const li of childrenByTag(ol, 'li')) {
		const a = li.childNodes.find((c): c is HTMLElement => isElement(c) && (tagOf(c) === 'a' || tagOf(c) === 'span'));
		const sub = childrenByTag(li, 'ol')[0];
		const children = sub ? parseNavList(sub, navFile) : [];
		const href = a?.getAttribute('href');
		if (!href) {
			// heading-only entry: keep its children
			out.push(...children);
			continue;
		}
		const { file, frag } = resolveHref(navFile, href);
		out.push({ title: textOf(a ?? null) || 'Untitled', file, frag, children });
	}
	return out;
}

function parseNcx(xml: string, ncxFile: string): TocEntry[] {
	const root = parseXhtml(xml);
	const navMap = findFirst(root, 'navmap');
	if (!navMap) return [];
	const walk = (el: HTMLElement): TocEntry[] =>
		childrenByTag(el, 'navpoint').flatMap((np) => {
			const label = textOf(findFirst(np, 'text'));
			const src = childrenByTag(np, 'content')[0]?.getAttribute('src');
			const children = walk(np);
			if (!src) return children;
			const { file, frag } = resolveHref(ncxFile, src);
			return [{ title: label || 'Untitled', file, frag, children }];
		});
	return walk(navMap);
}
