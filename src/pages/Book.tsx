import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { Link as RouterLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
	Alert,
	AppBar,
	Box,
	Button,
	Container,
	Fab,
	IconButton,
	LinearProgress,
	Skeleton,
	Stack,
	Toolbar,
	Tooltip,
	Typography,
	useMediaQuery,
	useTheme,
} from '@mui/material';
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded';
import ForumRoundedIcon from '@mui/icons-material/ForumRounded';
import MenuBookRoundedIcon from '@mui/icons-material/MenuBookRounded';
import DarkModeRoundedIcon from '@mui/icons-material/DarkModeRounded';
import LightModeRoundedIcon from '@mui/icons-material/LightModeRounded';
import UnfoldLessRoundedIcon from '@mui/icons-material/UnfoldLessRounded';

import { api, ApiError } from '../utils/client';
import { usePolling, useAppStatus } from '../hooks';
import { ThemeModeContext } from '../contexts';
import type { Book } from '../types/book';
import {
	ancestors,
	buildTree,
	formatEta,
	keysBelow,
	parseOpen,
	revealKeys,
	serializeOpen,
	targetKey,
	Tree,
	visibleRows,
} from '../utils/outline';
import { OutlineActions, OutlineNode } from '../components/OutlineNode';
import { Breadcrumbs } from '../components/Breadcrumbs';
import { OriginalPane } from '../components/OriginalPane';
import { ChatDrawer, DRAWER_WIDTH } from '../components/ChatDrawer';
import { BookCover } from '../components/BookCover';
import { BookStatusChip } from '../components/StatusChips';
import { APP_TITLE } from '../utils/constants';

const BUSY = new Set(['ingesting', 'processing', 'waiting']);

function isTypingTarget(t: EventTarget | null): boolean {
	const el = t as HTMLElement | null;
	if (!el || typeof el.closest !== 'function') return false;
	return !!el.closest('input, textarea, [contenteditable="true"], [role="dialog"], .MuiDrawer-root');
}

export const BookPage = () => {
	const params = useParams();
	const bookId = Number(params.id);
	const theme = useTheme();
	const phone = useMediaQuery(theme.breakpoints.down('sm'));
	const wide = useMediaQuery(theme.breakpoints.up('md'));
	const { mode, toggleThemeMode } = useContext(ThemeModeContext);
	const status = useAppStatus();

	const [book, setBook] = useState<Book | null>(null);
	const [tree, setTree] = useState<Tree | null>(null);
	const [error, setError] = useState<{ status: number; message: string } | null>(null);
	const [focusedKey, setFocusedKey] = useState<string | null>(null);
	const [originalId, setOriginalId] = useState<number | null>(null);
	const [chatOpen, setChatOpen] = useState(false);
	const [crumbId, setCrumbId] = useState<number | null>(null);
	const [flashId, setFlashId] = useState<number | null>(null);
	const [aboutOpen, setAboutOpen] = useState(false);
	const headerRef = useRef<HTMLDivElement>(null);
	const doneSeen = useRef<number>(-1);
	const treeFetchedAt = useRef(0);

	// ---- expanded state lives in the URL (?open=12,57,t57)
	const location = useLocation();
	const navigate = useNavigate();
	const openParam = new URLSearchParams(location.search).get('open');
	const open = useMemo(() => parseOpen(openParam), [openParam]);
	const setOpen = useCallback(
		(update: (s: Set<string>) => Set<string>) => {
			// read the live URL so several updates in one tick compose
			const current = parseOpen(new URLSearchParams(window.location.search).get('open'));
			const v = serializeOpen(update(current));
			navigate({ pathname: window.location.pathname, search: v ? `?open=${v}` : '' }, { replace: true });
		},
		[navigate],
	);

	// ---- data: the tree once, then light book polling; re-fetch the tree when summaries land
	const busy = book ? BUSY.has(book.status) : true;
	const refresh = usePolling(
		async () => {
			if (!Number.isInteger(bookId)) return;
			try {
				const b = await api.book(bookId);
				setBook(b);
				const done = (b.progress?.done ?? 0) * 1000 + (b.progress?.failed ?? 0);
				const stale = done !== doneSeen.current && Date.now() - treeFetchedAt.current > 6000;
				if (!treeFetchedAt.current || stale || (b.status === 'ready' && done !== doneSeen.current)) {
					treeFetchedAt.current = Date.now();
					const r = await api.tree(bookId);
					doneSeen.current = (r.book.progress?.done ?? 0) * 1000 + (r.book.progress?.failed ?? 0);
					setBook(r.book);
					setTree(buildTree(r.nodes));
				}
				setError(null);
			} catch (err) {
				setError({ status: err instanceof ApiError ? err.status : 0, message: (err as Error).message });
			}
		},
		busy ? 5000 : 30000,
	);

	const root = tree?.root ?? null;
	const rows = useMemo(() => (tree && root ? visibleRows(tree, root.id, open) : []), [tree, root, open]);

	const focusRow = useCallback((key: string, scroll = false) => {
		setFocusedKey(key);
		if (!scroll) return;
		requestAnimationFrame(() => {
			const el = document.querySelector<HTMLElement>(`[data-row-key="${key}"]`);
			el?.focus({ preventScroll: true });
			el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
		});
	}, []);

	const toggle = useCallback(
		(key: string) =>
			setOpen((s) => {
				const n = new Set(s);
				if (n.has(key)) n.delete(key);
				else n.add(key);
				return n;
			}),
		[setOpen],
	);

	const collapseBelow = useCallback(
		(nodeId: number) => {
			if (!tree) return;
			const drop = new Set(keysBelow(tree, nodeId));
			setOpen((s) => new Set(Array.from(s).filter((k) => !drop.has(k))));
		},
		[tree, setOpen],
	);

	const actions: OutlineActions = useMemo(
		() => ({
			toggle,
			focusRow: (key: string) => focusRow(key),
			openOriginal: (id: number) => setOriginalId(id),
			collapseBelow,
			retry: async (id: number) => {
				await api.retryNode(id).catch(() => {});
				refresh();
			},
		}),
		[toggle, focusRow, collapseBelow, refresh],
	);

	const scrollToBlock = useCallback((nodeId: number) => {
		const el = document.querySelector<HTMLElement>(`[data-block-id="${nodeId}"]`);
		if (!el) return;
		const offset = (headerRef.current?.getBoundingClientRect().height ?? 56) + 8;
		window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - offset, behavior: 'smooth' });
	}, []);

	/** Expand the outline down to a node (citation chips), then scroll to it and flash it. */
	const reveal = useCallback(
		(nodeId: number) => {
			if (!tree) return;
			const keys = revealKeys(tree, nodeId);
			// a cited passage opens straight to its original text
			if (tree.byId.get(nodeId)?.kind === 'passage') keys.push(`t${nodeId}`);
			setOpen((s) => new Set([...Array.from(s), ...keys]));
			setOriginalId(null);
			setFlashId(nodeId);
			window.setTimeout(() => scrollToBlock(nodeId), 380);
			window.setTimeout(() => setFlashId((f) => (f === nodeId ? null : f)), 3200);
		},
		[tree, setOpen, scrollToBlock],
	);

	// ---- keyboard: up/down move, right/Enter expand, left collapse / parent, o original
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (!tree || !root || e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
			if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Enter', 'o', 'Home', 'End'].includes(e.key)) return;
			if (!rows.length) return;
			const idx = rows.findIndex((r) => r.key === focusedKey);
			if (idx < 0) {
				if (e.key === 'ArrowDown' || e.key === 'Home') {
					e.preventDefault();
					focusRow(rows[0].key, true);
				}
				return;
			}
			const row = rows[idx];
			const key = targetKey(row.target);
			e.preventDefault();
			switch (e.key) {
				case 'ArrowDown':
					if (idx + 1 < rows.length) focusRow(rows[idx + 1].key, true);
					break;
				case 'ArrowUp':
					if (idx > 0) focusRow(rows[idx - 1].key, true);
					break;
				case 'Home':
					focusRow(rows[0].key, true);
					break;
				case 'End':
					focusRow(rows[rows.length - 1].key, true);
					break;
				case 'ArrowRight':
				case 'Enter': {
					if (key && !open.has(key)) {
						toggle(key);
						break;
					}
					// already open: step into the child's block (it renders after the last bullet pointing at it)
					const childId = row.target?.type === 'child' ? row.target.childId : null;
					const first = childId !== null ? rows.findIndex((r, j) => j > idx && r.blockId === childId) : -1;
					if (first >= 0) focusRow(rows[first].key, true);
					break;
				}
				case 'ArrowLeft': {
					if (key && open.has(key)) {
						toggle(key);
						break;
					}
					const parentRow = rows.find(
						(r) => r.target?.type === 'child' && r.target.childId === row.blockId && open.has(String(row.blockId)),
					);
					if (parentRow) focusRow(parentRow.key, true);
					break;
				}
				case 'o': {
					const target =
						row.target?.type === 'child'
							? row.target.childId
							: row.target?.type === 'text'
								? row.target.passageId
								: row.blockId;
					setOriginalId(target);
					break;
				}
			}
		};
		document.addEventListener('keydown', onKey);
		return () => document.removeEventListener('keydown', onKey);
	}, [tree, root, rows, focusedKey, open, toggle, focusRow]);

	// a focused row that disappeared (its block collapsed) no longer counts
	const activeKey = focusedKey && rows.some((r) => r.key === focusedKey) ? focusedKey : null;

	// ---- breadcrumb: the deepest open block crossing the line under the sticky header
	useEffect(() => {
		if (!tree) return;
		let raf = 0;
		const measure = () => {
			raf = 0;
			const header = headerRef.current?.getBoundingClientRect().bottom ?? 56;
			// the reading line: a third of the way down the visible area
			const line = header + (window.innerHeight - header) * 0.33;
			let best: number | null = null;
			let bestDepth = -1;
			document.querySelectorAll<HTMLElement>('[data-block-id]').forEach((el) => {
				const r = el.getBoundingClientRect();
				if (r.top <= line && r.bottom > line) {
					const nid = Number(el.dataset.blockId);
					const d = tree.byId.get(nid)?.depth ?? 0;
					if (d > bestDepth) {
						best = nid;
						bestDepth = d;
					}
				}
			});
			setCrumbId(best);
		};
		const onScroll = () => {
			if (!raf) raf = requestAnimationFrame(measure);
		};
		window.addEventListener('scroll', onScroll, { passive: true });
		window.addEventListener('resize', onScroll);
		const t = window.setTimeout(measure, 400);
		return () => {
			window.removeEventListener('scroll', onScroll);
			window.removeEventListener('resize', onScroll);
			window.clearTimeout(t);
			if (raf) cancelAnimationFrame(raf);
		};
	}, [tree, open]);

	const crumbPath = useMemo(() => {
		if (!tree || !root) return [];
		return crumbId !== null && tree.byId.has(crumbId) ? ancestors(tree, crumbId) : [root];
	}, [tree, root, crumbId]);
	const section = crumbPath.length > 1 ? crumbPath[crumbPath.length - 1] : null;

	const onCrumb = (nodeId: number) => {
		const isDeepest = crumbPath[crumbPath.length - 1]?.id === nodeId;
		if (!isDeepest) collapseBelow(nodeId);
		if (root && nodeId === root.id) {
			const el = document.querySelector<HTMLElement>(`[data-block-id="${root.id}"]`);
			const offset = (headerRef.current?.getBoundingClientRect().height ?? 56) + 8;
			if (el)
				window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - offset - 48, behavior: 'smooth' });
			return;
		}
		window.setTimeout(() => scrollToBlock(nodeId), isDeepest ? 0 : 250);
	};

	const strataReady = status?.strata === 'ready';
	const p = book?.progress;
	const eta = formatEta(book?.etaSeconds ?? null);
	const originalTitle = originalId !== null ? (tree?.byId.get(originalId)?.title ?? '') : '';

	if (error && !book) {
		return (
			<Container maxWidth='sm' sx={{ py: 6 }}>
				<Alert
					severity={error.status === 404 ? 'info' : 'error'}
					action={
						<Button component={RouterLink} to='/'>
							Library
						</Button>
					}>
					{error.status === 404 ? 'This book isn’t in BittyBook (it may have been deleted).' : error.message}
				</Alert>
			</Container>
		);
	}

	return (
		<>
			<Helmet>
				<title>{book ? `${book.title} | ${APP_TITLE}` : APP_TITLE}</title>
			</Helmet>
			<Box sx={{ mr: chatOpen && wide ? `${DRAWER_WIDTH}px` : 0, transition: 'margin 225ms ease' }}>
				<AppBar
					ref={headerRef}
					position='sticky'
					elevation={0}
					color='inherit'
					sx={{
						bgcolor: 'background.default',
						borderBottom: 1,
						borderColor: 'divider',
						backdropFilter: 'saturate(1.4) blur(8px)',
					}}>
					<Toolbar variant='dense' sx={{ gap: 0.5, px: { xs: 1, sm: 2 }, minHeight: 52 }}>
						<Tooltip title='Library'>
							<IconButton component={RouterLink} to='/' edge='start' aria-label='Back to the library'>
								<ArrowBackRoundedIcon />
							</IconButton>
						</Tooltip>
						{book && tree && <Breadcrumbs path={crumbPath} bookTitle={book.title} onSelect={onCrumb} />}
						{!tree && <Box sx={{ flex: 1 }} />}
						{!phone && (
							<Tooltip title={mode === 'dark' ? 'Light mode' : 'Dark mode'}>
								<IconButton onClick={toggleThemeMode} aria-label='Toggle light and dark mode'>
									{mode === 'dark' ? (
										<LightModeRoundedIcon fontSize='small' />
									) : (
										<DarkModeRoundedIcon fontSize='small' />
									)}
								</IconButton>
							</Tooltip>
						)}
						<Tooltip title='Ask the book'>
							<IconButton
								onClick={() => setChatOpen((o) => !o)}
								color={chatOpen ? 'primary' : 'default'}
								aria-label='Ask the book'
								aria-pressed={chatOpen}>
								<ForumRoundedIcon />
							</IconButton>
						</Tooltip>
					</Toolbar>
				</AppBar>

				<Container maxWidth='md' sx={{ py: { xs: 2, sm: 4 }, maxWidth: { md: 820 } }}>
					{/* ---- book header */}
					{book ? (
						<Stack direction='row' spacing={{ xs: 2, sm: 3 }} sx={{ mb: 3 }}>
							<BookCover book={book} width={phone ? 96 : 132} />
							<Box sx={{ minWidth: 0, flex: 1 }}>
								<Typography variant='h5' component='h1' sx={{ fontWeight: 750, lineHeight: 1.2 }}>
									{book.title}
								</Typography>
								{book.author && (
									<Typography color='text.secondary' sx={{ mt: 0.5 }}>
										{book.author}
									</Typography>
								)}
								<Stack direction='row' spacing={1} alignItems='center' sx={{ mt: 1.25, flexWrap: 'wrap', rowGap: 1 }}>
									<BookStatusChip book={book} />
									{book.wordCount > 0 && (
										<Typography variant='caption' color='text.secondary'>
											{book.wordCount.toLocaleString()} words
										</Typography>
									)}
									{(book.status === 'failed' || (p?.failed ?? 0) > 0) && (
										<Button
											size='small'
											onClick={async () => {
												await api.retryBook(book.id).catch(() => {});
												refresh();
											}}>
											Retry failed
										</Button>
									)}
								</Stack>
								{(book.status === 'processing' || book.status === 'waiting') && p && (
									<Box sx={{ mt: 1.25, maxWidth: 360 }}>
										<LinearProgress variant='determinate' value={p.percent} sx={{ height: 4, borderRadius: 1 }} />
										<Typography variant='caption' color='text.secondary'>
											{p.done}/{p.total} summaries
											{book.status === 'waiting' ? ' · paused until Strata is back' : eta ? ` · ${eta} left` : ''}
										</Typography>
									</Box>
								)}
								{!phone && (
									<Stack direction='row' spacing={1} sx={{ mt: 2 }}>
										<Button
											variant='outlined'
											size='small'
											startIcon={<ForumRoundedIcon />}
											onClick={() => setChatOpen(true)}>
											Ask the book
										</Button>
										{root && (
											<Button
												variant='text'
												size='small'
												startIcon={<MenuBookRoundedIcon />}
												onClick={() => setOriginalId(root.id)}>
												Read original
											</Button>
										)}
									</Stack>
								)}
							</Box>
						</Stack>
					) : (
						<Stack direction='row' spacing={3} sx={{ mb: 3 }}>
							<Skeleton variant='rounded' width={132} height={198} />
							<Box sx={{ flex: 1 }}>
								<Skeleton width='60%' height={40} />
								<Skeleton width='30%' />
							</Box>
						</Stack>
					)}

					{book?.status === 'ingest_failed' && (
						<Alert severity='error' sx={{ mb: 2 }}>
							BittyBook couldn’t read this EPUB: {book.error}
						</Alert>
					)}
					{book?.status === 'ingesting' && <LinearProgress sx={{ mb: 2 }} />}

					{(book?.blurb || book?.description) && (
						<Box sx={{ mb: 3 }}>
							<Typography
								sx={{
									lineHeight: 1.65,
									color: book.blurb ? 'text.primary' : 'text.secondary',
									...(aboutOpen
										? {}
										: {
												display: '-webkit-box',
												WebkitLineClamp: phone ? 4 : 6,
												WebkitBoxOrient: 'vertical',
												overflow: 'hidden',
											}),
								}}>
								{book.blurb || book.description}
							</Typography>
							{(book.blurb || book.description || '').length > (phone ? 220 : 480) && (
								<Button size='small' sx={{ px: 0, minWidth: 0 }} onClick={() => setAboutOpen((o) => !o)}>
									{aboutOpen ? 'Less' : 'More'}
								</Button>
							)}
						</Box>
					)}

					{/* ---- the outline */}
					{tree && root && (
						<Box>
							<Stack direction='row' alignItems='center' sx={{ mb: 0.5 }}>
								<Typography variant='overline' color='text.secondary' sx={{ flex: 1, letterSpacing: '0.08em' }}>
									{root.status === 'done' ? (root.headline ?? 'In brief') : 'Contents'}
								</Typography>
								{open.size > 0 && (
									<Tooltip title='Collapse everything'>
										<IconButton size='small' onClick={() => setOpen(() => new Set())} aria-label='Collapse everything'>
											<UnfoldLessRoundedIcon fontSize='small' />
										</IconButton>
									</Tooltip>
								)}
							</Stack>
							<OutlineNode
								tree={tree}
								nodeId={root.id}
								open={open}
								focusedKey={activeKey}
								flashId={flashId}
								actions={actions}
								level={0}
							/>
							{!phone && (
								<Typography variant='caption' color='text.disabled' sx={{ display: 'block', mt: 3 }}>
									Keys: ↑ ↓ move · → or Enter open · ← close / back up · o read original
								</Typography>
							)}
						</Box>
					)}
					{!tree && book && book.status !== 'ingest_failed' && (
						<Box>
							{[0, 1, 2, 3, 4].map((i) => (
								<Skeleton key={i} height={34} width={`${85 - i * 7}%`} />
							))}
						</Box>
					)}
					<Box sx={{ height: phone ? 96 : 48 }} />
				</Container>
			</Box>

			{phone && !chatOpen && (
				<Fab
					color='primary'
					aria-label='Ask the book'
					onClick={() => setChatOpen(true)}
					sx={{ position: 'fixed', right: 16, bottom: 'calc(16px + env(safe-area-inset-bottom))' }}>
					<ForumRoundedIcon />
				</Fab>
			)}

			<OriginalPane nodeId={originalId} title={originalTitle} onClose={() => setOriginalId(null)} />
			{Number.isInteger(bookId) && (
				<ChatDrawer
					bookId={bookId}
					open={chatOpen}
					onClose={() => setChatOpen(false)}
					tree={tree}
					section={section}
					onCite={reveal}
					strataReady={strataReady}
				/>
			)}
		</>
	);
};
