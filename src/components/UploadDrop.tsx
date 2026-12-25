import { DragEvent as ReactDragEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, LinearProgress, Stack, Typography } from '@mui/material';
import UploadFileRoundedIcon from '@mui/icons-material/UploadFileRounded';
import { uploadBooks, UploadResult } from '../utils/client';

interface UploadDropProps {
	onUploaded: (r: UploadResult) => void;
	compact?: boolean;
}

/** Drag-and-drop (anywhere on the page) or pick EPUBs; several at once. */
export const UploadDrop = ({ onUploaded, compact }: UploadDropProps) => {
	const input = useRef<HTMLInputElement>(null);
	const [dragging, setDragging] = useState(false);
	const [progress, setProgress] = useState<number | null>(null);
	const [message, setMessage] = useState<{ kind: 'error' | 'warning'; text: string } | null>(null);
	const depth = useRef(0);

	const send = useCallback(
		async (files: File[]) => {
			if (!files.length) return;
			setMessage(null);
			setProgress(0);
			try {
				const r = await uploadBooks(files, setProgress);
				if (r.rejected.length) {
					setMessage({
						kind: 'warning',
						text: `Skipped ${r.rejected.map((x) => x.name).join(', ')}: only EPUB files work for now.`,
					});
				}
				onUploaded(r);
			} catch (err) {
				setMessage({ kind: 'error', text: (err as Error).message });
			} finally {
				setProgress(null);
			}
		},
		[onUploaded],
	);

	// whole-window drop target
	useEffect(() => {
		const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
		const enter = (e: DragEvent) => {
			if (!hasFiles(e)) return;
			depth.current += 1;
			setDragging(true);
		};
		const leave = () => {
			depth.current = Math.max(0, depth.current - 1);
			if (!depth.current) setDragging(false);
		};
		const over = (e: DragEvent) => {
			if (hasFiles(e)) e.preventDefault();
		};
		const drop = (e: DragEvent) => {
			if (!hasFiles(e)) return;
			e.preventDefault();
			depth.current = 0;
			setDragging(false);
			void send(Array.from(e.dataTransfer?.files ?? []));
		};
		window.addEventListener('dragenter', enter);
		window.addEventListener('dragleave', leave);
		window.addEventListener('dragover', over);
		window.addEventListener('drop', drop);
		return () => {
			window.removeEventListener('dragenter', enter);
			window.removeEventListener('dragleave', leave);
			window.removeEventListener('dragover', over);
			window.removeEventListener('drop', drop);
		};
	}, [send]);

	const onDrop = (e: ReactDragEvent) => e.preventDefault();

	return (
		<Box>
			<input
				ref={input}
				type='file'
				accept='.epub,application/epub+zip'
				multiple
				hidden
				data-testid='upload-input'
				onChange={(e) => {
					void send(Array.from(e.target.files ?? []));
					e.target.value = '';
				}}
			/>
			<Box
				onDrop={onDrop}
				sx={{
					border: '1.5px dashed',
					borderColor: dragging ? 'primary.main' : 'text.disabled',
					bgcolor: dragging ? 'action.hover' : 'transparent',
					borderRadius: 3,
					px: 2.5,
					py: compact ? 1.5 : 4,
					textAlign: 'center',
					transition: 'all 160ms ease',
				}}>
				<Stack
					direction={compact ? 'row' : 'column'}
					spacing={compact ? 2 : 1.5}
					alignItems='center'
					justifyContent='center'>
					<UploadFileRoundedIcon sx={{ fontSize: compact ? 28 : 40, color: 'text.secondary' }} />
					<Typography color='text.secondary' sx={{ fontSize: compact ? 14 : 16 }}>
						{dragging ? 'Drop to add' : 'Drop EPUB files here'}
					</Typography>
					<Button
						variant='contained'
						disableElevation
						onClick={() => input.current?.click()}
						disabled={progress !== null}>
						Choose EPUBs
					</Button>
				</Stack>
				{progress !== null && (
					<Box sx={{ mt: 2 }}>
						<LinearProgress variant={progress < 1 ? 'determinate' : 'indeterminate'} value={progress * 100} />
						<Typography variant='caption' color='text.secondary'>
							{progress < 1 ? `Uploading ${Math.round(progress * 100)}%` : 'Reading…'}
						</Typography>
					</Box>
				)}
			</Box>
			{message && (
				<Alert severity={message.kind} sx={{ mt: 1.5 }} onClose={() => setMessage(null)}>
					{message.text}
				</Alert>
			)}
			{dragging && (
				<Box
					sx={{
						position: 'fixed',
						inset: 0,
						zIndex: 2000,
						pointerEvents: 'none',
						border: '3px dashed',
						borderColor: 'primary.main',
						bgcolor: 'rgba(80, 90, 200, 0.12)',
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'center',
					}}>
					<Typography variant='h5' sx={{ bgcolor: 'background.paper', px: 3, py: 1.5, borderRadius: 2 }}>
						Drop EPUBs to add them
					</Typography>
				</Box>
			)}
		</Box>
	);
};
