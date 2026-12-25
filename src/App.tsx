import { useMemo, useState } from 'react';
import { CssBaseline, ThemeProvider } from '@mui/material';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';

import { ErrorBoundary } from './components/ErrorBoundary';
import { Library } from './pages/Library';
import { BookPage } from './pages/Book';
import { ThemeModeContext } from './contexts';

import { getAppTheme } from './styles/theme';

const MODE_KEY = 'bittybook.themeMode';

function initialMode(): 'light' | 'dark' {
	try {
		return window.localStorage.getItem(MODE_KEY) === 'light' ? 'light' : 'dark';
	} catch {
		return 'dark';
	}
}

function App() {
	const [mode, setMode] = useState<'light' | 'dark'>(initialMode);
	const theme = useMemo(() => getAppTheme(mode), [mode]);
	const themeMode = useMemo(
		() => ({
			mode,
			toggleThemeMode: () =>
				setMode((m) => {
					const next = m === 'dark' ? 'light' : 'dark';
					try {
						window.localStorage.setItem(MODE_KEY, next);
					} catch {
						// private mode: keep it for this visit only
					}
					return next;
				}),
		}),
		[mode],
	);

	return (
		<ThemeModeContext.Provider value={themeMode}>
			<ThemeProvider theme={theme}>
				<CssBaseline />
				<Router>
					<ErrorBoundary>
						<Routes>
							<Route path='/' element={<Library />} />
							<Route path='/book/:id' element={<BookPage />} />
							<Route path='*' element={<Library />} />
						</Routes>
					</ErrorBoundary>
				</Router>
			</ThemeProvider>
		</ThemeModeContext.Provider>
	);
}

export default App;
