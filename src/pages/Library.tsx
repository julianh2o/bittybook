import { useCallback, useContext, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { Link as RouterLink } from 'react-router-dom';
import {
	Alert,
	Box,
	Button,
	Card,
	CardActionArea,
	Container,
	Dialog,
	DialogActions,
	DialogContent,
	DialogContentText,
	DialogTitle,
	IconButton,
	LinearProgress,
	Menu,
	MenuItem,
	Skeleton,
	Stack,
	Tooltip,
	Typography,
} from '@mui/material';
import MoreVertRoundedIcon from '@mui/icons-material/MoreVertRounded';
import DarkModeRoundedIcon from '@mui/icons-material/DarkModeRounded';
import LightModeRoundedIcon from '@mui/icons-material/LightModeRounded';
import AutoStoriesRoundedIcon from '@mui/icons-material/AutoStoriesRounded';

import { api } from '../utils/client';
import { usePolling, useAppStatus } from '../hooks';
import { ThemeModeContext } from '../contexts';
import type { Book } from '../types/book';
import { UploadDrop } from '../components/UploadDrop';
import { BookCover } from '../components/BookCover';
import { BookStatusChip, StrataChip } from '../components/StatusChips';
import { APP_TITLE } from '../utils/constants';
import { formatEta } from '../utils/outline';

const BUSY = new Set(['ingesting', 'processing', 'waiting']);

export const Library = () => {
	const [books, setBooks] = useState<Book[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [menu, setMenu] = useState<{ anchor: HTMLElement; book: Book } | null>(null);
	const [confirmDelete, setConfirmDelete] = useState<Book | null>(null);
	const status = useAppStatus();
	const { mode, toggleThemeMode } = useContext(ThemeModeContext);

	const busy = books?.some((b) => BUSY.has(b.status)) ?? false;
	const refresh = usePolling(
		async () => {
			try {
				setBooks(await api.books());
				setError(null);
			} catch (err) {
				setError((err as Error).message);
			}
		},
		busy ? 4000 : 20000,
	);

	const onUploaded = useCallback(() => refresh(), [refresh]);

	const doDelete = async (b: Book) => {
		setConfirmDelete(null);
		await api.deleteBook(b.id).catch((err: Error) => setError(err.message));
		refresh();
	};

	return (
		<>
			<Helmet>
				<title>{APP_TITLE}</title>
			</Helmet>
			<Container maxWidth='lg' sx={{ py: { xs: 2, sm: 4 } }}>
				<Stack direction='row' alignItems='center' spacing={1.5} sx={{ mb: 3 }}>
					<AutoStoriesRoundedIcon color='primary' sx={{ fontSize: 32 }} />
					<Box sx={{ flex: 1, minWidth: 0 }}>
						<Typography variant='h5' component='h1' sx={{ fontWeight: 750, lineHeight: 1.1 }}>
							{APP_TITLE}
						</Typography>
						<Typography variant='body2' color='text.secondary'>
							Summaries you can open up, all the way down to the page.
						</Typography>
					</Box>
					<StrataChip status={status} />
					<Tooltip title={mode === 'dark' ? 'Light mode' : 'Dark mode'}>
						<IconButton onClick={toggleThemeMode} aria-label='Toggle light and dark mode'>
							{mode === 'dark' ? <LightModeRoundedIcon /> : <DarkModeRoundedIcon />}
						</IconButton>
					</Tooltip>
				</Stack>

				<UploadDrop onUploaded={onUploaded} compact={!!books?.length} />

				{error && (
					<Alert severity='error' sx={{ mt: 2 }}>
						{error}
					</Alert>
				)}

				<Box
					sx={{
						mt: 3,
						display: 'grid',
						gap: { xs: 2, sm: 3 },
						gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(auto-fill, minmax(170px, 1fr))' },
					}}>
					{books === null &&
						[0, 1, 2, 3].map((i) => (
							<Box key={i}>
								<Skeleton variant='rounded' sx={{ aspectRatio: '2 / 3', height: 'auto' }} />
								<Skeleton width='80%' />
							</Box>
						))}
					{books?.map((b) => (
						<Card key={b.id} elevation={0} sx={{ bgcolor: 'transparent', position: 'relative', overflow: 'visible' }}>
							<CardActionArea
								component={RouterLink}
								to={`/book/${b.id}`}
								sx={{ borderRadius: 2, p: 0.5 }}
								aria-label={`Open ${b.title}`}>
								<BookCover book={b} />
								<Box sx={{ pt: 1.25, px: 0.25 }}>
									<Typography
										sx={{
											fontWeight: 650,
											lineHeight: 1.25,
											display: '-webkit-box',
											WebkitLineClamp: 2,
											WebkitBoxOrient: 'vertical',
											overflow: 'hidden',
										}}>
										{b.title}
									</Typography>
									{b.author && (
										<Typography variant='body2' color='text.secondary' noWrap>
											{b.author}
										</Typography>
									)}
								</Box>
							</CardActionArea>
							<Stack direction='row' alignItems='center' spacing={0.5} sx={{ px: 0.75, pt: 0.75 }}>
								<BookStatusChip book={b} />
								<Box sx={{ flex: 1 }} />
								<IconButton
									size='small'
									aria-label={`More for ${b.title}`}
									onClick={(e) => setMenu({ anchor: e.currentTarget, book: b })}>
									<MoreVertRoundedIcon fontSize='small' />
								</IconButton>
							</Stack>
							{(b.status === 'processing' || b.status === 'waiting') && b.progress && (
								<Box sx={{ px: 0.75, pt: 0.75 }}>
									<LinearProgress
										variant='determinate'
										value={b.progress.percent}
										sx={{ borderRadius: 1, height: 4 }}
									/>
									{b.etaSeconds !== null && (
										<Typography variant='caption' color='text.secondary'>
											{formatEta(b.etaSeconds)} left
										</Typography>
									)}
								</Box>
							)}
						</Card>
					))}
				</Box>

				{books?.length === 0 && (
					<Box sx={{ textAlign: 'center', color: 'text.secondary', mt: 6 }}>
						<Typography variant='h6'>No books yet</Typography>
						<Typography variant='body2'>
							Add an EPUB above. You can read it right away; the summaries fill in as Strata works through it.
						</Typography>
					</Box>
				)}
			</Container>

			<Menu anchorEl={menu?.anchor} open={!!menu} onClose={() => setMenu(null)}>
				{menu && (menu.book.status === 'failed' || menu.book.status === 'ingest_failed') && (
					<MenuItem
						onClick={async () => {
							const b = menu.book;
							setMenu(null);
							await api.retryBook(b.id).catch((err: Error) => setError(err.message));
							refresh();
						}}>
						Retry failed parts
					</MenuItem>
				)}
				<MenuItem
					sx={{ color: 'error.main' }}
					onClick={() => {
						setConfirmDelete(menu?.book ?? null);
						setMenu(null);
					}}>
					Delete book
				</MenuItem>
			</Menu>

			<Dialog open={!!confirmDelete} onClose={() => setConfirmDelete(null)}>
				<DialogTitle>Delete “{confirmDelete?.title}”?</DialogTitle>
				<DialogContent>
					<DialogContentText>
						This removes the book, its summaries and its chat history from BittyBook. The EPUB file is deleted too.
					</DialogContentText>
				</DialogContent>
				<DialogActions>
					<Button onClick={() => setConfirmDelete(null)}>Cancel</Button>
					<Button
						color='error'
						variant='contained'
						disableElevation
						onClick={() => confirmDelete && doDelete(confirmDelete)}>
						Delete
					</Button>
				</DialogActions>
			</Dialog>
		</>
	);
};
