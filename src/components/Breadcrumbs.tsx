import { Fragment, useEffect, useRef } from 'react';
import { Box, ButtonBase, Typography } from '@mui/material';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import type { OutlineNode } from '../types/book';
import { crumbLabel } from '../utils/outline';

interface BreadcrumbsProps {
	/** root ... deepest expanded node in view */
	path: OutlineNode[];
	bookTitle: string;
	onSelect: (nodeId: number) => void;
}

/** Sticky trail of where you are in the outline; tap a crumb to scroll and fold back to it. */
export const Breadcrumbs = ({ path, bookTitle, onSelect }: BreadcrumbsProps) => {
	const scroller = useRef<HTMLDivElement>(null);
	// keep the deepest crumb visible on narrow screens
	useEffect(() => {
		const el = scroller.current;
		if (el) el.scrollLeft = el.scrollWidth;
	}, [path]);

	return (
		<Box
			ref={scroller}
			component='nav'
			aria-label='Where you are in the book'
			sx={{
				display: 'flex',
				alignItems: 'center',
				overflowX: 'auto',
				whiteSpace: 'nowrap',
				scrollbarWidth: 'none',
				'&::-webkit-scrollbar': { display: 'none' },
				minWidth: 0,
				flex: 1,
			}}>
			{path.map((n, i) => {
				const last = i === path.length - 1;
				return (
					<Fragment key={n.id}>
						{i > 0 && <ChevronRightRoundedIcon sx={{ fontSize: 16, color: 'text.disabled', flexShrink: 0 }} />}
						<ButtonBase
							onClick={() => onSelect(n.id)}
							aria-current={last ? 'location' : undefined}
							sx={{ borderRadius: 1, px: 0.75, py: 0.5, flexShrink: 0, '&:hover': { bgcolor: 'action.hover' } }}>
							<Typography
								variant='body2'
								sx={{
									fontWeight: last ? 650 : 500,
									color: last ? 'text.primary' : 'text.secondary',
									maxWidth: { xs: 180, sm: 280 },
								}}
								noWrap>
								{i === 0 ? crumbLabel({ ...n, title: bookTitle }, 28) : crumbLabel(n)}
							</Typography>
						</ButtonBase>
					</Fragment>
				);
			})}
		</Box>
	);
};
