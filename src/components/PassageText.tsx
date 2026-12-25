import { useEffect, useState } from 'react';
import { Alert, Box, Skeleton } from '@mui/material';
import { styled } from '@mui/material/styles';
import { api } from '../utils/client';
import type { Passage } from '../types/book';
import { READING_FONT } from '../styles/theme';

/** Book-text typography: serif, comfortable measure, visibly different from summaries. */
export const ReadingText = styled(Box)(({ theme }) => ({
	fontFamily: READING_FONT,
	fontSize: '1.08rem',
	lineHeight: 1.72,
	maxWidth: '68ch',
	color: theme.palette.text.primary,
	hyphens: 'manual',
	overflowWrap: 'break-word',
	'& p': { margin: '0 0 0.9em' },
	'& p:last-child': { marginBottom: 0 },
	'& h4, & h5': {
		fontFamily: theme.typography.fontFamily,
		fontSize: '0.95rem',
		fontWeight: 700,
		letterSpacing: '0.01em',
		margin: '1.4em 0 0.5em',
		color: theme.palette.text.secondary,
	},
	'& blockquote': {
		margin: '0 0 0.9em',
		padding: '0.1em 0 0.1em 1em',
		borderLeft: `3px solid ${theme.palette.divider}`,
		fontStyle: 'italic',
	},
	'& ul, & ol': { margin: '0 0 0.9em', paddingLeft: '1.4em' },
	'& table': {
		borderCollapse: 'collapse',
		margin: '0 0 0.9em',
		fontSize: '0.92em',
		display: 'block',
		overflowX: 'auto',
	},
	'& td, & th': { border: `1px solid ${theme.palette.divider}`, padding: '0.3em 0.6em', verticalAlign: 'top' },
	'& pre': { whiteSpace: 'pre-wrap', fontSize: '0.9em' },
	'& sup': { fontSize: '0.7em', lineHeight: 0 },
}));

const cache = new Map<number, Promise<{ passages: Passage[] }>>();

/** Fetch (once) the raw passages under a node. */
export function loadOriginal(nodeId: number): Promise<{ passages: Passage[] }> {
	let p = cache.get(nodeId);
	if (!p) {
		p = api.original(nodeId).catch((err) => {
			cache.delete(nodeId);
			throw err;
		});
		cache.set(nodeId, p);
	}
	return p;
}

/** One passage's original text, inline in the outline. */
export const PassageText = ({ passageId }: { passageId: number }) => {
	const [html, setHtml] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		let alive = true;
		loadOriginal(passageId)
			.then((r) => alive && setHtml(r.passages.map((p) => p.rawHtml ?? '').join('\n')))
			.catch((err: Error) => alive && setError(err.message));
		return () => {
			alive = false;
		};
	}, [passageId]);

	return (
		<Box
			sx={{
				my: 1,
				ml: { xs: 0.5, sm: 3.5 },
				px: { xs: 2, sm: 3 },
				py: 2,
				borderRadius: 2,
				bgcolor: (t) => (t.palette.mode === 'dark' ? 'rgba(255, 244, 225, 0.045)' : 'rgba(120, 90, 40, 0.06)'),
				border: '1px solid',
				borderColor: 'divider',
			}}>
			{error && <Alert severity='error'>{error}</Alert>}
			{!error && html === null && (
				<Box>
					<Skeleton width='95%' />
					<Skeleton width='90%' />
					<Skeleton width='70%' />
				</Box>
			)}
			{/* sanitized server-side: whitelisted tags, no attributes */}
			{html !== null && <ReadingText dangerouslySetInnerHTML={{ __html: html }} />}
		</Box>
	);
};
