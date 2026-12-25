// Debug: print the shaped outline for an EPUB. Usage: npx tsx server/scripts/dump-outline.ts book.epub [--text]
import fs from 'fs';
import { parseEpub } from '../ingest/epub';
import { buildOutline } from '../pipeline/outline';
import { TNode, treeDepth } from '../pipeline/group';

const file = process.argv[2];
if (!file) {
	console.error('usage: dump-outline <book.epub> [--text]');
	process.exit(2);
}
const showText = process.argv.includes('--text');
const t0 = Date.now();
const epub = parseEpub(fs.readFileSync(file));
const { root, passages, dropped } = buildOutline(epub);
const ms = Date.now() - t0;

let nodes = 0;
const widths: number[] = [];
const sizes: number[] = [];
const print = (n: TNode, indent: string) => {
	nodes++;
	if (n.children.length) widths.push(n.children.length);
	if (n.kind === 'passage') sizes.push(n.words);
	console.log(`${indent}${n.kind} [${n.children.length}] ${n.words}w  ${n.title}`);
	if (showText && n.text) console.log(`${indent}    > ${n.text.slice(0, 160).replace(/\n/g, ' / ')}`);
	for (const c of n.children) print(c, indent + '  ');
};
print(root, '');
sizes.sort((a, b) => a - b);
console.log('---');
console.log(`title: ${epub.title} | author: ${epub.author} | cover: ${epub.cover ? epub.cover.mediaType : 'none'}`);
console.log(`description: ${(epub.description || '').slice(0, 120)}`);
console.log(`nodes ${nodes}, passages ${passages}, depth ${treeDepth(root)}, parse+shape ${ms}ms`);
console.log(`children per parent: min ${Math.min(...widths)} max ${Math.max(...widths)}`);
console.log(
	`passage words: min ${sizes[0]} median ${sizes[Math.floor(sizes.length / 2)]} max ${sizes[sizes.length - 1]}`,
);
console.log(`dropped: ${dropped.join(' | ')}`);
