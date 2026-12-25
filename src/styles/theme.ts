import { createTheme, responsiveFontSizes, Theme } from '@mui/material/styles';

/** Serif stack for the book's own text (raw passages, original pane). */
export const READING_FONT =
	'"Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, "Times New Roman", serif';

export const getAppTheme = (mode: 'light' | 'dark'): Theme => {
	let theme = createTheme({
		palette: {
			mode,
			primary: {
				main: mode === 'dark' ? '#9aa6ff' : '#4f5bd5',
				light: '#b8c0ff',
				dark: '#3d48b8',
			},
			secondary: {
				main: mode === 'dark' ? '#d7a86e' : '#9a6a2f',
			},
			background: {
				default: mode === 'dark' ? '#121218' : '#f6f4ef',
				paper: mode === 'dark' ? '#1b1b24' : '#ffffff',
			},
			text:
				mode === 'dark'
					? { primary: 'rgba(240, 238, 232, 0.94)', secondary: 'rgba(240, 238, 232, 0.62)' }
					: { primary: 'rgba(28, 26, 22, 0.92)', secondary: 'rgba(28, 26, 22, 0.6)' },
			error: {
				main: '#ef6b5b',
			},
			warning: {
				main: '#f0a54a',
			},
			success: {
				main: '#6cbf7a',
			},
			info: {
				main: '#5fb4e6',
			},
		},
		typography: {
			fontFamily: '"Inter", "Roboto", "Helvetica", "Arial", sans-serif',
			h1: { fontWeight: 700 },
			h2: { fontWeight: 700 },
			h3: { fontWeight: 700 },
			h4: { fontWeight: 650 },
			h5: { fontWeight: 600 },
			h6: { fontWeight: 600 },
		},
		shape: {
			borderRadius: 12,
		},
		components: {
			MuiButton: {
				styleOverrides: {
					root: {
						textTransform: 'none',
						fontWeight: 600,
						borderRadius: 8,
					},
				},
			},
			MuiPaper: {
				styleOverrides: {
					root: {
						backgroundImage: 'none',
					},
				},
			},
			MuiChip: {
				styleOverrides: {
					root: { fontWeight: 600 },
				},
			},
			MuiCard: {
				styleOverrides: {
					root: {
						borderRadius: 12,
					},
				},
			},
		},
	});
	theme = responsiveFontSizes(theme);
	return theme;
};
