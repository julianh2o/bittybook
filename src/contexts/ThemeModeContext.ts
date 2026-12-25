import { createContext } from 'react';

interface ThemeModeContextType {
	mode: 'light' | 'dark';
	toggleThemeMode: () => void;
}

export const ThemeModeContext = createContext<ThemeModeContextType>({
	mode: 'dark',
	toggleThemeMode: () => {},
});
