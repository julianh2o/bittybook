import { useState } from 'react';
import { Box, Typography } from '@mui/material';
import { coverUrl } from '../utils/client';
import type { Book } from '../types/book';

/** Cover image, or a typographic placeholder when the EPUB has none (or it fails to load). */
export const BookCover = ({
	book,
	width,
}: {
	book: Pick<Book, 'id' | 'title' | 'author' | 'hasCover'>;
	width?: number | string;
}) => {
	const [broken, setBroken] = useState(false);
	const hue = (book.title.split('').reduce((h, c) => h + c.charCodeAt(0), 0) * 37) % 360;
	return (
		<Box
			sx={{
				width: width ?? '100%',
				aspectRatio: '2 / 3',
				borderRadius: 1.5,
				overflow: 'hidden',
				flexShrink: 0,
				boxShadow: '0 6px 18px rgba(0,0,0,0.28)',
				bgcolor: 'background.paper',
			}}>
			{book.hasCover && !broken ? (
				<Box
					component='img'
					src={coverUrl(book.id)}
					alt=''
					loading='lazy'
					onError={() => setBroken(true)}
					sx={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
				/>
			) : (
				<Box
					sx={{
						height: '100%',
						p: 1.5,
						display: 'flex',
						flexDirection: 'column',
						justifyContent: 'space-between',
						background: `linear-gradient(160deg, hsl(${hue} 35% 32%), hsl(${(hue + 40) % 360} 40% 18%))`,
						color: '#f4efe6',
					}}>
					<Typography sx={{ fontWeight: 700, fontSize: 15, lineHeight: 1.25 }}>{book.title}</Typography>
					{book.author && <Typography sx={{ fontSize: 12, opacity: 0.8 }}>{book.author}</Typography>}
				</Box>
			)}
		</Box>
	);
};
