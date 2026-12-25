import { useEffect, useState } from 'react';
import {
	Alert,
	Box,
	CircularProgress,
	Divider,
	Drawer,
	IconButton,
	Stack,
	Typography,
	useMediaQuery,
	useTheme,
} from '@mui/material';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import type { Passage } from '../types/book';
import { loadOriginal, ReadingText } from './PassageText';

interface OriginalPaneProps {
	nodeId: number | null;
	title: string;
	onClose: () => void;
}

/** Reading pane with every original passage under a node, in order. */
export const OriginalPane = ({ nodeId, title, onClose }: OriginalPaneProps) => {
	const theme = useTheme();
	const phone = useMediaQuery(theme.breakpoints.down('sm'));
	const [loaded, setLoaded] = useState<{ id: number; passages: Passage[] | null; error: string | null } | null>(null);

	useEffect(() => {
		if (nodeId === null) return;
		let alive = true;
		loadOriginal(nodeId)
			.then((r) => alive && setLoaded({ id: nodeId, passages: r.passages, error: null }))
			.catch((err: Error) => alive && setLoaded({ id: nodeId, passages: null, error: err.message }));
		return () => {
			alive = false;
		};
	}, [nodeId]);

	// only show what was loaded for the node currently asked for
	const current = loaded && loaded.id === nodeId ? loaded : null;
	const passages = current?.passages ?? null;
	const error = current?.error ?? null;

	const words = passages?.reduce((s, p) => s + p.wordCount, 0) ?? 0;

	return (
		<Drawer
			anchor='right'
			open={nodeId !== null}
			onClose={onClose}
			slotProps={{ paper: { sx: { width: phone ? '100vw' : 'min(760px, 92vw)', bgcolor: 'background.default' } } }}>
			<Stack
				direction='row'
				alignItems='center'
				spacing={1}
				sx={{
					px: 2,
					py: 1.25,
					position: 'sticky',
					top: 0,
					bgcolor: 'background.default',
					zIndex: 1,
					borderBottom: 1,
					borderColor: 'divider',
				}}>
				<Box sx={{ flex: 1, minWidth: 0 }}>
					<Typography variant='overline' color='text.secondary' sx={{ lineHeight: 1.4 }}>
						Original text
						{passages ? ` · ${words.toLocaleString()} words · ~${Math.max(1, Math.round(words / 250))} min` : ''}
					</Typography>
					<Typography sx={{ fontWeight: 650 }} noWrap>
						{title}
					</Typography>
				</Box>
				<IconButton onClick={onClose} aria-label='Close original text'>
					<CloseRoundedIcon />
				</IconButton>
			</Stack>
			<Box sx={{ px: { xs: 2.5, sm: 5 }, py: 3 }}>
				{error && <Alert severity='error'>{error}</Alert>}
				{!error && passages === null && (
					<Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
						<CircularProgress size={28} />
					</Box>
				)}
				{passages?.map((p, i) => (
					<Box key={p.id} sx={{ mb: 3 }}>
						{i > 0 && <Divider sx={{ mb: 3, opacity: 0.5 }} />}
						<Typography variant='caption' color='text.secondary' sx={{ display: 'block', mb: 1 }}>
							{p.title}
						</Typography>
						<ReadingText dangerouslySetInnerHTML={{ __html: p.rawHtml ?? '' }} />
					</Box>
				))}
			</Box>
		</Drawer>
	);
};
