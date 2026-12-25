import { memo } from 'react';
import { Box, Button, Collapse, IconButton, Skeleton, Stack, Tooltip, Typography } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import MenuBookRoundedIcon from '@mui/icons-material/MenuBookRounded';
import UnfoldLessRoundedIcon from '@mui/icons-material/UnfoldLessRounded';
import type { OutlineNode as OutlineNodeT } from '../types/book';
import { blockRows, renderPoints, Row, targetKey, Tree } from '../utils/outline';
import { RichText } from './RichText';
import { PassageText } from './PassageText';

export interface OutlineActions {
	toggle: (key: string) => void;
	focusRow: (key: string) => void;
	openOriginal: (nodeId: number) => void;
	collapseBelow: (nodeId: number) => void;
	retry: (nodeId: number) => void;
}

interface OutlineNodeProps {
	tree: Tree;
	nodeId: number;
	open: Set<string>;
	focusedKey: string | null;
	flashId: number | null;
	actions: OutlineActions;
	level: number;
}

const KIND_LABEL: Record<string, string> = {
	part: 'Part',
	chapter: 'Chapter',
	section: 'Section',
	group: 'Stretch',
	passage: 'Passage',
	book: 'Book',
};

const RAIL_HUES = [235, 30, 160, 285, 200, 340];

const flash = keyframes`
	0%, 35% { background-color: rgba(154, 166, 255, 0.24); box-shadow: inset 3px 0 0 rgba(154, 166, 255, 0.9); }
	100% { background-color: transparent; box-shadow: none; }
`;

interface BulletRowProps {
	row: Row;
	expanded: boolean;
	focused: boolean;
	actions: OutlineActions;
}

const BulletRow = memo(function BulletRow({ row, expanded, focused, actions }: BulletRowProps) {
	const key = targetKey(row.target);
	const expandable = !!key;
	const isText = row.target?.type === 'text';
	return (
		<Box
			role='treeitem'
			aria-expanded={expandable ? expanded : undefined}
			aria-selected={focused}
			tabIndex={focused ? 0 : -1}
			data-row-key={row.key}
			onClick={() => {
				actions.focusRow(row.key);
				if (key) actions.toggle(key);
			}}
			onKeyDown={(e) => {
				// Space toggles like a button (arrows/Enter are handled by the outline)
				if (e.key === ' ' && key) {
					e.preventDefault();
					actions.toggle(key);
				}
			}}
			sx={{
				display: 'flex',
				alignItems: 'flex-start',
				gap: 0.75,
				py: { xs: 1, sm: 0.75 },
				pr: 1,
				pl: 0.25,
				minHeight: 44,
				borderRadius: 1.5,
				cursor: expandable ? 'pointer' : 'default',
				outline: 'none',
				transition: 'background-color 120ms ease',
				'&:hover': expandable ? { bgcolor: 'action.hover' } : undefined,
				'&:focus-visible, &[aria-selected="true"]:focus': {
					boxShadow: (t) => `inset 0 0 0 2px ${t.palette.primary.main}`,
				},
				WebkitTapHighlightColor: 'transparent',
			}}>
			<Box
				sx={{
					width: 28,
					height: 28,
					flexShrink: 0,
					display: 'flex',
					alignItems: 'center',
					justifyContent: 'center',
					mt: '-1px',
				}}>
				{expandable ? (
					<ChevronRightRoundedIcon
						fontSize='small'
						sx={{
							color: isText ? 'secondary.main' : 'primary.main',
							transform: expanded ? 'rotate(90deg)' : 'none',
							transition: 'transform 180ms ease',
						}}
					/>
				) : (
					<Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: 'text.disabled' }} />
				)}
			</Box>
			<Typography
				component='div'
				sx={{
					flex: 1,
					minWidth: 0,
					lineHeight: 1.55,
					pt: '2px',
					color: row.fallback && isText ? 'text.secondary' : 'text.primary',
					fontStyle: row.fallback && isText ? 'italic' : 'normal',
				}}>
				<RichText text={row.text} />
			</Typography>
		</Box>
	);
});

/** One node's block: its bullets, each expanding inline into the child it summarizes (or raw text). */
export const OutlineNode = memo(function OutlineNode({
	tree,
	nodeId,
	open,
	focusedKey,
	flashId,
	actions,
	level,
}: OutlineNodeProps) {
	const node = tree.byId.get(nodeId) as OutlineNodeT | undefined;
	if (!node) return null;
	const rows = blockRows(tree, node);
	const points = renderPoints(rows);
	const isRoot = node.parentId === null;
	const pending = node.status !== 'done';
	const rail = `hsla(${RAIL_HUES[level % RAIL_HUES.length]}, 70%, 70%, 0.35)`;

	return (
		<Box
			data-block-id={node.id}
			role={isRoot ? 'tree' : 'group'}
			aria-label={isRoot ? 'Book outline' : node.title}
			sx={{
				position: 'relative',
				...(isRoot
					? {}
					: {
							ml: { xs: 1.25, sm: 1.75 },
							pl: { xs: 1, sm: 1.5 },
							borderLeft: `2px solid ${rail}`,
							my: 0.5,
						}),
				animation: flashId === node.id ? `${flash} 3s ease-out` : undefined,
				borderRadius: isRoot ? 0 : '0 8px 8px 0',
			}}>
			{!isRoot && (
				<Stack direction='row' alignItems='center' spacing={0.5} sx={{ pt: 0.5, pl: 0.5, minHeight: 32 }}>
					<Typography
						variant='caption'
						color='text.secondary'
						sx={{ flex: 1, minWidth: 0, letterSpacing: '0.02em' }}
						noWrap>
						<Box
							component='span'
							sx={{ fontWeight: 700, textTransform: 'uppercase', fontSize: '0.68rem', mr: 0.75, opacity: 0.8 }}>
							{KIND_LABEL[node.kind] ?? node.kind}
						</Box>
						{node.kind === 'passage' || node.kind === 'group' ? `${node.wordCount.toLocaleString()} words` : node.title}
					</Typography>
					<Tooltip title='Read original (o)'>
						<IconButton
							size='small'
							aria-label={`Read the original text of ${node.title}`}
							onClick={() => actions.openOriginal(node.id)}>
							<MenuBookRoundedIcon sx={{ fontSize: 18 }} />
						</IconButton>
					</Tooltip>
					<Tooltip title='Collapse all below'>
						<IconButton
							size='small'
							aria-label={`Collapse everything under ${node.title}`}
							onClick={() => actions.collapseBelow(node.id)}>
							<UnfoldLessRoundedIcon sx={{ fontSize: 18 }} />
						</IconButton>
					</Tooltip>
				</Stack>
			)}

			{node.headline && !isRoot && node.status === 'done' && (
				<Typography sx={{ fontWeight: 650, pl: 0.75, pb: 0.25, lineHeight: 1.4 }}>
					<RichText text={node.headline} />
				</Typography>
			)}

			{pending && node.status !== 'failed' && (
				<Box sx={{ pl: 0.75, py: 0.5 }} aria-label='Summary in progress'>
					<Skeleton width='72%' sx={{ animationDuration: '2.4s' }} />
					<Typography variant='caption' color='text.secondary'>
						{node.kind === 'passage'
							? 'Summary on its way. The original text is ready below.'
							: 'Summary on its way. Its parts are below.'}
					</Typography>
				</Box>
			)}
			{node.status === 'failed' && (
				<Stack direction='row' alignItems='center' spacing={1} sx={{ pl: 0.75, py: 0.5 }}>
					<Typography variant='caption' color='error.main' sx={{ flex: 1 }}>
						Couldn’t summarize this part{node.error ? `: ${node.error}` : ''}
					</Typography>
					<Button size='small' onClick={() => actions.retry(node.id)}>
						Retry
					</Button>
				</Stack>
			)}

			<Box>
				{rows.map((row, i) => {
					const key = targetKey(row.target);
					const isOpen = !!key && open.has(key);
					const isPoint = !!key && points.get(key) === i;
					return (
						<Box key={row.key}>
							<BulletRow row={row} expanded={isOpen} focused={focusedKey === row.key} actions={actions} />
							{isPoint && row.target?.type === 'child' && (
								<Collapse in={isOpen} timeout='auto' mountOnEnter unmountOnExit>
									<OutlineNode
										tree={tree}
										nodeId={row.target.childId}
										open={open}
										focusedKey={focusedKey}
										flashId={flashId}
										actions={actions}
										level={level + 1}
									/>
								</Collapse>
							)}
							{isPoint && row.target?.type === 'text' && (
								<Collapse in={isOpen} timeout='auto' mountOnEnter unmountOnExit>
									<PassageText passageId={row.target.passageId} />
								</Collapse>
							)}
						</Box>
					);
				})}
			</Box>
		</Box>
	);
});
