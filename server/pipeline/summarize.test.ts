import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSummary, SummaryFormatError, passagePrompt, parentPrompt } from './summarize';

describe('parseSummary', () => {
	it('accepts a passage summary, even fenced', () => {
		const s = parseSummary(
			'```json\n{"headline": " Deception wins wars ", "bullets": ["Seem weak when strong.", "Seem far when near."]}\n```',
			0,
			false,
		);
		expect(s.headline).toBe('Deception wins wars');
		expect(s.bullets).toEqual([
			{ text: 'Seem weak when strong.', child: null },
			{ text: 'Seem far when near.', child: null },
		]);
	});

	it('maps parent bullets to children, fills uncovered children and keeps reading order', () => {
		const reply = JSON.stringify({
			headline: 'Part one',
			bullets: [
				{ text: 'About part three', child: 3 },
				{ text: 'About part one', child: '1' },
				{ text: 'No valid child', child: 99 },
			],
		});
		const s = parseSummary(reply, 4, false, ['h1', 'h2', 'h3', 'h4']);
		// an invalid child falls back to the previous bullet's child (part one here)
		expect(s.bullets).toEqual([
			{ text: 'About part one', child: 1 },
			{ text: 'No valid child', child: 1 },
			{ text: 'h2', child: 2 },
			{ text: 'About part three', child: 3 },
			{ text: 'h4', child: 4 },
		]);
	});

	it('keeps the blurb for the book root', () => {
		const s = parseSummary('{"headline":"h","blurb":"A short blurb.","bullets":[{"text":"x","child":1}]}', 1, true);
		expect(s.blurb).toBe('A short blurb.');
	});

	it('rejects unusable replies', () => {
		expect(() => parseSummary('I think the passage is about war.', 0, false)).toThrow(SummaryFormatError);
		expect(() => parseSummary('{"bullets":["x"]}', 0, false)).toThrow(/headline/);
		expect(() => parseSummary('{"headline":"h","bullets":[]}', 0, false)).toThrow(/empty/);
	});

	it('builds prompts that number children and ask for coverage', () => {
		expect(passagePrompt({ title: 'T', author: 'A' }, 'Ch 1', 'text', 100)).toContain('2-3 bullets');
		const p = parentPrompt(
			{ title: 'T', author: null },
			'Ch 1',
			'Ch 1',
			[
				{ title: 'One', headline: 'H1', bullets: [{ text: 'b1', child: null }] },
				{ title: 'Two', headline: 'H2', bullets: [] },
			],
			false,
		);
		expect(p).toContain('[1] One');
		expect(p).toContain('[2] Two');
		expect(p).toContain('Every part from 1 to 2');
	});
});

// ---- the repair round, with Strata mocked
const complete = vi.fn();
vi.mock('../llm', () => ({ complete: (...args: unknown[]) => complete(...args) }));

describe('summarizeNode repair round', () => {
	beforeEach(() => {
		complete.mockReset();
	});

	it('asks once more when the first reply is not valid JSON', async () => {
		const { prisma } = await import('../db');
		const { summarizeNode } = await import('./summarize');
		const book = await prisma.book.create({ data: { title: 'Repair test', epubPath: 'x', status: 'ready' } });
		const node = await prisma.node.create({
			data: {
				bookId: book.id,
				ord: 0,
				depth: 1,
				seq: 0,
				kind: 'passage',
				title: 'P',
				text: 'Some text here.',
				wordCount: 3,
			},
		});
		complete
			.mockResolvedValueOnce({ content: 'Sure! Here is a summary.', finishReason: 'stop', ms: 1, completionTokens: 5 })
			.mockResolvedValueOnce({
				content: '{"headline":"Fixed","bullets":["One"]}',
				finishReason: 'stop',
				ms: 1,
				completionTokens: 5,
			});
		await summarizeNode(node.id);
		expect(complete).toHaveBeenCalledTimes(2);
		const after = await prisma.node.findUnique({ where: { id: node.id } });
		expect(after?.status).toBe('done');
		expect(after?.headline).toBe('Fixed');
		await prisma.book.delete({ where: { id: book.id } });
	});

	it('gives up after the repair round fails too', async () => {
		const { prisma } = await import('../db');
		const { summarizeNode } = await import('./summarize');
		const book = await prisma.book.create({ data: { title: 'Repair fail', epubPath: 'x', status: 'ready' } });
		const node = await prisma.node.create({
			data: { bookId: book.id, ord: 0, depth: 1, seq: 0, kind: 'passage', title: 'P', text: 'Text.', wordCount: 1 },
		});
		complete.mockResolvedValue({ content: 'nope', finishReason: 'stop', ms: 1, completionTokens: 1 });
		await expect(summarizeNode(node.id)).rejects.toThrow(SummaryFormatError);
		await prisma.book.delete({ where: { id: book.id } });
	});
});
