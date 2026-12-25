import { render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

describe('App', () => {
	beforeEach(() => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				const body = String(url).endsWith('/api/status')
					? {
							llm: { enabled: false, model: null, host: null },
							strata: 'off',
							strataModel: null,
							running: null,
							lastError: null,
							secondsPerCall: null,
						}
					: { books: [] };
				return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
			}),
		);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('renders the library with an upload target and the empty state', async () => {
		render(
			<HelmetProvider>
				<App />
			</HelmetProvider>,
		);

		expect(screen.getByText('BittyBook')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /choose epubs/i })).toBeInTheDocument();
		expect(await screen.findByText(/no books yet/i)).toBeInTheDocument();
		expect(await screen.findByText(/summaries off/i)).toBeInTheDocument();
	});
});
