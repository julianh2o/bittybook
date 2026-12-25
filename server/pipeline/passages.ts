import { Block, collapse, countWords } from '../ingest/html';

export interface Passage {
	title: string | null;
	html: string;
	text: string;
	words: number;
	/** Starts at a natural break (a heading) */
	brk: boolean;
}

export interface PassageOptions {
	/** Soft minimum: a passage is only cut once it has at least half this many words */
	min: number;
	/** Soft maximum: cut before a paragraph that would push past this */
	max: number;
}

export const DEFAULT_PASSAGE_OPTIONS: PassageOptions = { min: 600, max: 900 };

/** Split an over-long paragraph at sentence boundaries into chunks of roughly `max` words. */
function splitLongBlock(b: Block, max: number): Block[] {
	const sentences = b.text.match(/[^.!?]+[.!?]+["'”’)\]]*\s*|[^.!?]+$/g) || [b.text];
	const chunks: Block[] = [];
	let cur = '';
	for (const s of sentences) {
		if (cur && countWords(cur) + countWords(s) > max) {
			chunks.push(textBlock(cur));
			cur = '';
		}
		cur += s;
	}
	if (cur.trim()) chunks.push(textBlock(cur));
	return chunks;
}

function textBlock(text: string): Block {
	const t = collapse(text);
	const esc = t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	return { kind: 'para', html: `<p>${esc}</p>`, text: t, words: countWords(t), ids: [] };
}

/** A heading block made from a title (used when sibling TOC sections are packed together). */
export function headingBlock(title: string): Block {
	const t = collapse(title);
	const esc = t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	return { kind: 'heading', level: 3, html: `<h4>${esc}</h4>`, text: t, words: countWords(t), ids: [] };
}

interface Draft {
	blocks: Block[];
	words: number;
	title: string | null;
	brk: boolean;
}

/**
 * Pack a run of blocks into passages of ~min-max words. Whole paragraphs only (a paragraph over
 * 1.6x max is split at sentences). Headings are the preferred cut points: a heading starts a new
 * passage once the current one has min/2 words, so tiny sections fold into their neighbours.
 * A short tail merges back into the passage before it.
 */
export function packPassages(blocks: Block[], opts: PassageOptions = DEFAULT_PASSAGE_OPTIONS): Passage[] {
	const content = blocks
		.filter((b) => b.text)
		.flatMap((b) => (b.kind === 'para' && b.words > opts.max * 1.6 ? splitLongBlock(b, opts.max) : [b]));
	const drafts: Draft[] = [];
	let cur: Draft | null = null;
	let lastHeading: string | null = null;
	const half = opts.min / 2;

	const start = (b: Block): Draft => {
		const heading = b.kind === 'heading';
		return {
			blocks: [],
			words: 0,
			title: heading ? b.text : lastHeading ? `${lastHeading} (cont.)` : null,
			brk: heading,
		};
	};

	for (const b of content) {
		if (b.kind === 'heading') {
			if (!cur || cur.words >= half) {
				if (cur) drafts.push(cur);
				cur = start(b);
			}
			cur.blocks.push(b);
			lastHeading = b.text;
			continue;
		}
		if (!cur) cur = start(b);
		else if (cur.words + b.words > opts.max && cur.words >= half) {
			drafts.push(cur);
			cur = start(b);
		}
		cur.blocks.push(b);
		cur.words += b.words;
	}
	if (cur) drafts.push(cur);

	// a short tail folds back into its predecessor
	if (drafts.length > 1) {
		const tail = drafts[drafts.length - 1];
		const prev = drafts[drafts.length - 2];
		if (tail.words < opts.min * 0.4 && prev.words + tail.words <= opts.max * 1.3) {
			prev.blocks.push(...tail.blocks);
			prev.words += tail.words;
			drafts.pop();
		}
	}

	return drafts
		.filter((d) => d.words > 0)
		.map((d) => ({
			title: d.title,
			html: d.blocks.map((b) => b.html).join('\n'),
			text: d.blocks.map((b) => b.text).join('\n\n'),
			words: d.words,
			brk: d.brk,
		}));
}
