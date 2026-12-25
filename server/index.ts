import express from 'express';
import cors from 'cors';
import compression from 'compression';
import path from 'path';
import { config } from './config';
import { prisma } from './db';
import apiRouter from './api';
import { getBuildPath } from './utils/paths';
import { startQueue, stopQueue } from './pipeline/queue';
import { resumeIngests } from './pipeline/ingest';

const app = express();

app.use(cors());
app.use(
	compression({
		// SSE (ask-the-book) must not be buffered by gzip
		filter: (req, res) =>
			!String(res.getHeader('Content-Type') || '').includes('text/event-stream') && compression.filter(req, res),
	}) as unknown as express.RequestHandler, // @types/compression still targets Express 4 types
);
app.use(express.json({ limit: '1mb' }));

// Mount API routes
app.use('/api', apiRouter);

// Serve static files and SPA fallback for client-side routing
// This must be after all API routes
if (config.isProduction) {
	const buildPath = getBuildPath();
	app.use(express.static(buildPath));

	// SPA fallback - use middleware instead of route pattern for Express 5 compatibility
	app.use(function (_req, res) {
		res.sendFile(path.join(buildPath, 'index.html'));
	});
}

// Start the server
// Check for TypeScript (server/index.ts), old compiled (server/dist/index.js), or new compiled (build/index.js) paths
if (
	process.argv[1]?.includes('server/index') ||
	process.argv[1]?.includes('server/dist/index') ||
	process.argv[1]?.includes('build/index')
) {
	app.listen(config.port, async () => {
		console.log(`BittyBook running on http://localhost:${config.port}`);

		// Test database connection
		try {
			await prisma.$connect();
			console.log('Database connected successfully');
		} catch (error) {
			console.error('Failed to connect to database:', error);
			process.exit(1);
		}
		console.log(
			config.llm.enabled
				? `Summaries via ${config.llm.baseUrl} (${config.llm.model})`
				: 'Summaries and chat are off (BITTYBOOK_BASE_URL / BITTYBOOK_MODEL unset)',
		);
		await startQueue();
		void resumeIngests();
	});

	const shutdown = async () => {
		await stopQueue().catch(() => {});
		process.exit(0);
	};
	process.on('SIGTERM', shutdown);
	process.on('SIGINT', shutdown);
}

export default app;
