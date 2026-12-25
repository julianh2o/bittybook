import { Chip, Tooltip } from '@mui/material';
import type { AppStatus, Book } from '../types/book';
import { formatEta } from '../utils/outline';

/** One chip for a book's state: processing 42% / waiting for Strata / ready / failed n. */
export const BookStatusChip = ({ book, size = 'small' }: { book: Book; size?: 'small' | 'medium' }) => {
	const p = book.progress;
	switch (book.status) {
		case 'ingesting':
			return <Chip size={size} label='Reading EPUB…' color='info' variant='outlined' />;
		case 'ingest_failed':
			return (
				<Tooltip title={book.error || ''}>
					<Chip size={size} label='Could not read' color='error' variant='outlined' />
				</Tooltip>
			);
		case 'processing': {
			const eta = formatEta(book.etaSeconds);
			return (
				<Tooltip title={eta ? `${eta} left` : 'Summarizing'}>
					<Chip size={size} label={`Summarizing ${p?.percent ?? 0}%`} color='primary' variant='outlined' />
				</Tooltip>
			);
		}
		case 'waiting':
			return (
				<Tooltip title='Summaries pause while Strata is down and pick up again when it is back. The original text is readable now.'>
					<Chip size={size} label={`Waiting for Strata · ${p?.percent ?? 0}%`} color='warning' variant='outlined' />
				</Tooltip>
			);
		case 'summaries_off':
			return <Chip size={size} label='Summaries off' variant='outlined' />;
		case 'failed':
			return <Chip size={size} label={`${p?.failed ?? 0} failed`} color='error' variant='outlined' />;
		case 'ready':
		default:
			return <Chip size={size} label='Ready' color='success' variant='outlined' />;
	}
};

/** Strata badge for the header. */
export const StrataChip = ({ status }: { status: AppStatus | null }) => {
	if (!status) return null;
	const spc = status.secondsPerCall ? `~${Math.round(status.secondsPerCall)} s per summary` : 'not measured yet';
	const map = {
		ready: {
			label: 'Strata ready',
			color: 'success' as const,
			tip: `${status.strataModel ?? status.llm.model ?? ''} · ${spc}`,
		},
		loading: {
			label: 'Strata loading',
			color: 'warning' as const,
			tip: 'Strata is loading its model; summaries resume on their own.',
		},
		offline: {
			label: 'Strata offline',
			color: 'warning' as const,
			tip: 'Summaries and chat wait until Strata is back. Reading still works.',
		},
		off: {
			label: 'Summaries off',
			color: 'default' as const,
			tip: 'No Strata configured (BITTYBOOK_BASE_URL / BITTYBOOK_MODEL).',
		},
	}[status.strata];
	return (
		<Tooltip title={map.tip}>
			<Chip size='small' variant='outlined' color={map.color} label={map.label} />
		</Tooltip>
	);
};
