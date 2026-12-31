import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from './config';
import { health, invalidateHealth } from './llm';

// health(): Strata answers GET /health; an OpenAI-compatible server without it (Ollama) is probed via GET <base>/models
let server: http.Server;
let mode: 'strata' | 'ollama' | 'ollama-missing' = 'strata';
let base = '';
const saved = { ...config.llm };

beforeAll(async () => {
	server = http.createServer((req, res) => {
		res.setHeader('Content-Type', 'application/json');
		if (req.url === '/health') {
			if (mode === 'strata') return res.end(JSON.stringify({ loaded: true, model: 'flash' }));
			res.statusCode = 404;
			return res.end('404 page not found');
		}
		if (req.url === '/v1/models') {
			const ids = mode === 'ollama' ? ['other:1b', 'glimmer:30b'] : ['other:1b'];
			return res.end(JSON.stringify({ object: 'list', data: ids.map((id) => ({ id, object: 'model' })) }));
		}
		res.statusCode = 404;
		res.end('{}');
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
	Object.assign(config.llm, { baseUrl: base, model: 'glimmer:30b', enabled: true });
});
afterAll(async () => {
	Object.assign(config.llm, saved);
	invalidateHealth();
	await new Promise((r) => server.close(r));
});

describe('llm health', () => {
	it('uses Strata /health when the server has it', async () => {
		mode = 'strata';
		const h = await health(true);
		expect(h.state).toBe('ready');
		expect(h.model).toBe('flash');
	});
	it('falls back to /models when /health is 404 (Ollama) and the model is listed', async () => {
		mode = 'ollama';
		const h = await health(true);
		expect(h.state).toBe('ready');
		expect(h.model).toBe('glimmer:30b');
	});
	it('is offline when /models does not list the configured model', async () => {
		mode = 'ollama-missing';
		const h = await health(true);
		expect(h.state).toBe('offline');
		expect(h.detail).toContain("glimmer:30b isn't on the server");
	});
});
