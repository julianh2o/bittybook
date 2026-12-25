import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
	Alert,
	Box,
	Chip,
	CircularProgress,
	Drawer,
	IconButton,
	InputBase,
	Stack,
	ToggleButton,
	ToggleButtonGroup,
	Tooltip,
	Typography,
	useMediaQuery,
	useTheme,
} from '@mui/material';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import SendRoundedIcon from '@mui/icons-material/SendRounded';
import DeleteSweepRoundedIcon from '@mui/icons-material/DeleteSweepRounded';
import type { ChatMessage, OutlineNode } from '../types/book';
import { api, askBook } from '../utils/client';
import { crumbLabel, Tree } from '../utils/outline';

interface ChatDrawerProps {
	bookId: number;
	open: boolean;
	onClose: () => void;
	tree: Tree | null;
	/** The section in view ("this section" scope); null at the top of the book */
	section: OutlineNode | null;
	onCite: (nodeId: number) => void;
	strataReady: boolean;
}

const STATUS_TEXT: Record<string, string> = {
	searching: 'Looking through the book…',
	waiting: 'Waiting for Strata…',
	thinking: 'Thinking…',
};

export const DRAWER_WIDTH = 420;

/** Turn [#123] citations into links the markdown renderer hands to <Citation>. */
export function linkCitations(text: string): string {
	return text.replace(/\[#(\d+)\]/g, '[#$1](#cite-$1)');
}

/** Chip text: the node's headline once summarized, else its title plus its position (passages share titles). */
export function citationLabel(node: OutlineNode): string {
	if (node.headline) return crumbLabel(node, 28);
	const base = node.title.replace(/\s*\(cont\.\)$/, '');
	const short = base.length > 22 ? `${base.slice(0, 21).trimEnd()}…` : base;
	return node.kind === 'passage' ? `${short} §${node.ord + 1}` : short;
}

const Citation = ({ id, tree, onCite }: { id: number; tree: Tree | null; onCite: (id: number) => void }) => {
	const node = tree?.byId.get(id);
	if (!node) return null;
	return (
		<Chip
			component='button'
			size='small'
			clickable
			onClick={() => onCite(id)}
			label={citationLabel(node)}
			title={node.headline ? `${node.title}: ${node.headline}` : node.title}
			sx={{ mx: 0.25, height: 22, fontSize: '0.72rem', verticalAlign: 'baseline', cursor: 'pointer' }}
			color='primary'
			variant='outlined'
		/>
	);
};

const Answer = ({ text, tree, onCite }: { text: string; tree: Tree | null; onCite: (id: number) => void }) => (
	<Box
		sx={{
			'& p': { my: 0.75 },
			'& ul, & ol': { pl: 2.5, my: 0.75 },
			lineHeight: 1.6,
			fontSize: '0.95rem',
			overflowWrap: 'break-word',
		}}>
		<ReactMarkdown
			components={{
				a: ({ href, children }) => {
					const m = /^#cite-(\d+)$/.exec(href || '');
					if (m) return <Citation id={Number(m[1])} tree={tree} onCite={onCite} />;
					return (
						<a href={href} target='_blank' rel='noreferrer'>
							{children}
						</a>
					);
				},
			}}>
			{linkCitations(text)}
		</ReactMarkdown>
	</Box>
);

/** Ask-the-book chat: right drawer on desktop, bottom sheet on the phone. */
export const ChatDrawer = ({ bookId, open, onClose, tree, section, onCite, strataReady }: ChatDrawerProps) => {
	const theme = useTheme();
	const phone = useMediaQuery(theme.breakpoints.down('sm'));
	const [messages, setMessages] = useState<ChatMessage[] | null>(null);
	const [draft, setDraft] = useState('');
	const [scope, setScope] = useState<'book' | 'section'>('book');
	const [streaming, setStreaming] = useState<{ text: string; status: string } | null>(null);
	const [error, setError] = useState<string | null>(null);
	const abort = useRef<AbortController | null>(null);
	const bottom = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open || messages !== null) return;
		api
			.chat(bookId)
			.then(setMessages)
			.catch((err: Error) => setError(err.message));
	}, [open, bookId, messages]);

	useEffect(() => {
		bottom.current?.scrollIntoView({ block: 'end' });
	}, [messages, streaming?.text, open]);

	useEffect(() => () => abort.current?.abort(), []);

	const effectiveScope = scope === 'section' && section ? section : null;

	const send = async (e?: FormEvent) => {
		e?.preventDefault();
		const question = draft.trim();
		if (!question || streaming) return;
		setDraft('');
		setError(null);
		setStreaming({ text: '', status: 'searching' });
		abort.current = new AbortController();
		await askBook(
			bookId,
			question,
			effectiveScope?.id ?? null,
			{
				onUser: (m) => setMessages((prev) => [...(prev ?? []), m]),
				onStatus: (s) => setStreaming((cur) => (cur ? { ...cur, status: s } : cur)),
				onText: (d) => setStreaming((cur) => ({ status: 'writing', text: (cur?.text ?? '') + d })),
				onDone: (m) => {
					setMessages((prev) => [...(prev ?? []), m]);
					setStreaming(null);
				},
				onError: (msg) => {
					setError(msg);
					setStreaming(null);
					setDraft((d) => d || question);
				},
			},
			abort.current.signal,
		);
		setStreaming(null);
	};

	const onKey = (e: KeyboardEvent) => {
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			void send();
		}
	};

	const clear = async () => {
		if (!window.confirm('Clear this book’s chat history?')) return;
		await api.clearChat(bookId);
		setMessages([]);
	};

	const cite = (id: number) => {
		onCite(id);
		if (phone) onClose();
	};

	return (
		<Drawer
			anchor={phone ? 'bottom' : 'right'}
			open={open}
			onClose={onClose}
			variant={phone ? 'temporary' : 'persistent'}
			slotProps={{
				paper: {
					sx: phone
						? { height: '86dvh', borderTopLeftRadius: 16, borderTopRightRadius: 16 }
						: { width: DRAWER_WIDTH, borderLeft: 1, borderColor: 'divider', bgcolor: 'background.paper' },
				},
			}}>
			<Stack sx={{ height: '100%' }}>
				{phone && <Box sx={{ width: 36, height: 4, borderRadius: 2, bgcolor: 'divider', mx: 'auto', mt: 1 }} />}
				<Stack direction='row' alignItems='center' spacing={1} sx={{ px: 2, pt: 1.5, pb: 1 }}>
					<Typography sx={{ fontWeight: 700, flex: 1 }}>Ask the book</Typography>
					<Tooltip title='Clear history'>
						<span>
							<IconButton size='small' onClick={clear} disabled={!messages?.length} aria-label='Clear chat history'>
								<DeleteSweepRoundedIcon fontSize='small' />
							</IconButton>
						</span>
					</Tooltip>
					<IconButton size='small' onClick={onClose} aria-label='Close chat'>
						<CloseRoundedIcon fontSize='small' />
					</IconButton>
				</Stack>
				<Box sx={{ px: 2, pb: 1 }}>
					<ToggleButtonGroup
						size='small'
						exclusive
						fullWidth
						value={effectiveScope ? 'section' : 'book'}
						onChange={(_e, v) => v && setScope(v)}
						aria-label='What to ask about'
						sx={{
							'& .MuiToggleButton-root.Mui-selected, & .MuiToggleButton-root.Mui-selected:hover': {
								bgcolor: 'primary.main',
								color: 'primary.contrastText',
							},
						}}>
						<ToggleButton value='book' sx={{ textTransform: 'none' }}>
							Whole book
						</ToggleButton>
						<ToggleButton value='section' disabled={!section} sx={{ textTransform: 'none', minWidth: 0 }}>
							<Box component='span' sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
								{section ? `This section: ${crumbLabel(section, 24)}` : 'This section'}
							</Box>
						</ToggleButton>
					</ToggleButtonGroup>
				</Box>

				<Box sx={{ flex: 1, overflowY: 'auto', px: 2, py: 1 }} aria-live='polite'>
					{messages === null && !error && (
						<Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
							<CircularProgress size={22} />
						</Box>
					)}
					{messages?.length === 0 && !streaming && (
						<Typography variant='body2' color='text.secondary' sx={{ py: 2 }}>
							Ask anything about the book. Answers cite the parts they came from; tap a citation to open it in the
							outline.
						</Typography>
					)}
					{messages?.map((m) =>
						m.role === 'user' ? (
							<Box key={m.id} sx={{ display: 'flex', justifyContent: 'flex-end', my: 1 }}>
								<Box
									sx={{
										bgcolor: 'primary.main',
										color: 'primary.contrastText',
										px: 1.5,
										py: 1,
										borderRadius: 2,
										borderBottomRightRadius: 4,
										maxWidth: '85%',
									}}>
									<Typography variant='body2' sx={{ whiteSpace: 'pre-wrap' }}>
										{m.content}
									</Typography>
									{m.scopeNodeId && tree?.byId.get(m.scopeNodeId) && (
										<Typography variant='caption' sx={{ opacity: 0.8 }}>
											in {crumbLabel(tree.byId.get(m.scopeNodeId)!, 30)}
										</Typography>
									)}
								</Box>
							</Box>
						) : (
							<Box key={m.id} sx={{ my: 1 }}>
								<Answer text={m.content} tree={tree} onCite={cite} />
							</Box>
						),
					)}
					{streaming && (
						<Box sx={{ my: 1 }}>
							{streaming.text ? (
								<Answer text={streaming.text} tree={tree} onCite={cite} />
							) : (
								<Stack direction='row' spacing={1} alignItems='center' sx={{ color: 'text.secondary' }}>
									<CircularProgress size={14} />
									<Typography variant='body2'>{STATUS_TEXT[streaming.status] ?? 'Working…'}</Typography>
								</Stack>
							)}
						</Box>
					)}
					{error && (
						<Alert severity='warning' sx={{ my: 1 }}>
							{error}
						</Alert>
					)}
					<div ref={bottom} />
				</Box>

				<Box
					component='form'
					onSubmit={send}
					sx={{
						p: 1.5,
						borderTop: 1,
						borderColor: 'divider',
						pb: phone ? 'calc(12px + env(safe-area-inset-bottom))' : 1.5,
					}}>
					{!strataReady && !error && (
						<Typography variant='caption' color='warning.main' sx={{ display: 'block', mb: 0.75 }}>
							Strata is offline right now, so chat is paused until it’s back.
						</Typography>
					)}
					<Stack direction='row' spacing={1} alignItems='flex-end'>
						<InputBase
							multiline
							maxRows={5}
							value={draft}
							onChange={(e) => setDraft(e.target.value)}
							onKeyDown={onKey}
							placeholder={effectiveScope ? 'Ask about this section…' : 'Ask about the book…'}
							inputProps={{ 'aria-label': 'Your question' }}
							sx={{ flex: 1, px: 1.5, py: 1, borderRadius: 2, bgcolor: 'action.hover', fontSize: '0.95rem' }}
						/>
						<IconButton
							type='submit'
							color='primary'
							disabled={!draft.trim() || !!streaming}
							aria-label='Send question'>
							<SendRoundedIcon />
						</IconButton>
					</Stack>
				</Box>
			</Stack>
		</Drawer>
	);
};
