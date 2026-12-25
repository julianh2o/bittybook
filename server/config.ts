import 'dotenv/config';
import path from 'path';
import appRoot from 'app-root-path';

interface LlmConfig {
	/** OpenAI-compatible base URL, e.g. http://10.10.0.40:8080/v1 */
	baseUrl: string;
	model: string;
	apiKey: string;
	/** Whole-reply cap for one call, in ms */
	timeoutMs: number;
	/** Thinking budget: none (thinking off) | low | medium | high | default (model's own) */
	reasoningEffort: string;
	/** Processing and chat are off (and the UI says so) unless base URL + model are set */
	enabled: boolean;
}

interface Config {
	port: number;
	nodeEnv: 'development' | 'production' | 'test';
	isProduction: boolean;
	isDevelopment: boolean;
	isTest: boolean;
	database: {
		url: string;
	};
	/** Uploaded EPUBs, covers and the search index live here */
	dataDir: string;
	/** Max upload size per EPUB, in bytes */
	maxUploadBytes: number;
	llm: LlmConfig;
}

function getOptionalEnv(key: string, defaultValue: string): string {
	return process.env[key] || defaultValue;
}

function createConfig(): Config {
	const nodeEnv = (process.env.NODE_ENV || 'development') as Config['nodeEnv'];
	const baseUrl = (process.env.BITTYBOOK_BASE_URL || '').replace(/\/+$/, '');
	const model = process.env.BITTYBOOK_MODEL || '';

	return {
		port: parseInt(getOptionalEnv('PORT', '2999'), 10),
		nodeEnv,
		isProduction: nodeEnv === 'production',
		isDevelopment: nodeEnv === 'development',
		isTest: nodeEnv === 'test',
		database: {
			url: getOptionalEnv('DATABASE_URL', 'file:./data/db.db'),
		},
		dataDir: path.resolve(getOptionalEnv('BITTYBOOK_DATA_DIR', path.join(appRoot.path, 'data'))),
		maxUploadBytes: parseInt(getOptionalEnv('BITTYBOOK_MAX_UPLOAD_MB', '100'), 10) * 1024 * 1024,
		llm: {
			baseUrl,
			model,
			apiKey: process.env.BITTYBOOK_API_KEY || '',
			timeoutMs: parseInt(getOptionalEnv('BITTYBOOK_TIMEOUT', '600'), 10) * 1000,
			reasoningEffort: getOptionalEnv('BITTYBOOK_REASONING_EFFORT', 'low').toLowerCase(),
			enabled: Boolean(baseUrl && model),
		},
	};
}

// Create and export the config
export const config = createConfig();
