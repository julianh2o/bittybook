import { config } from './config';

/**
 * Strata client (OpenAI-compatible chat completions). Server-side only. Every call goes through one
 * priority lock, so Strata sees one BittyBook request at a time and chat jumps ahead of the queue.
 */

export interface ChatMessageIn {
	role: 'system' | 'user' | 'assistant';
	content: string;
}

export interface CompleteOptions {
	maxTokens?: number;
	temperature?: number;
	signal?: AbortSignal;
	/** Lower runs first. Chat = 0, summaries = 10 */
	priority?: number;
}

export interface CompleteResult {
	content: string;
	finishReason: string | null;
	ms: number;
	completionTokens: number | null;
}

/** Strata is not reachable or not loaded: the work should wait, not count as a failed attempt. */
export class LlmUnavailableError extends Error {}
/** Strata answered but the reply is unusable (empty content, HTTP 4xx/5xx with a body). */
export class LlmReplyError extends Error {}

export type StrataState = 'off' | 'ready' | 'loading' | 'offline';

export interface HealthInfo {
	state: StrataState;
	model: string | null;
	checkedAt: number;
	detail?: string;
}

// ---- priority lock
interface Waiter {
	priority: number;
	seq: number;
	resolve: () => void;
}
let busy = false;
let waiterSeq = 0;
const waiters: Waiter[] = [];

async function acquire(priority: number): Promise<() => void> {
	if (!busy) {
		busy = true;
	} else {
		await new Promise<void>((resolve) => {
			waiters.push({ priority, seq: waiterSeq++, resolve });
			waiters.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
		});
	}
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const next = waiters.shift();
		if (next) next.resolve();
		else busy = false;
	};
}

export function llmEnabled(): boolean {
	return config.llm.enabled;
}

export function llmInfo() {
	let host: string | null = null;
	try {
		host = config.llm.baseUrl ? new URL(config.llm.baseUrl).host : null;
	} catch {
		host = null;
	}
	return { enabled: config.llm.enabled, model: config.llm.model || null, host };
}

function healthUrl(): string {
	const u = new URL(config.llm.baseUrl);
	return `${u.protocol}//${u.host}/health`;
}

let healthCache: HealthInfo | null = null;
const HEALTH_TTL_OK = 15_000;
const HEALTH_TTL_BAD = 10_000;

export function invalidateHealth(): void {
	healthCache = null;
}

/** Probe Strata's GET /health (no auth), else an OpenAI-compatible /models list. Cached briefly; never starts or stops the server. */
export async function health(force = false): Promise<HealthInfo> {
	if (!config.llm.enabled) return { state: 'off', model: null, checkedAt: Date.now() };
	const now = Date.now();
	if (!force && healthCache) {
		const ttl = healthCache.state === 'ready' ? HEALTH_TTL_OK : HEALTH_TTL_BAD;
		if (now - healthCache.checkedAt < ttl) return healthCache;
	}
	let info: HealthInfo;
	try {
		const res = await fetch(healthUrl(), { signal: AbortSignal.timeout(4000) });
		const body = (await res.json().catch(() => ({}))) as { loaded?: boolean; model?: string; status?: string };
		if (res.ok && body.loaded === true) info = { state: 'ready', model: body.model || null, checkedAt: now };
		else if (res.status === 404) info = await modelsHealth(now);
		else
			info = {
				state: res.ok ? 'loading' : 'offline',
				model: body.model || null,
				checkedAt: now,
				detail: `HTTP ${res.status}`,
			};
	} catch (err) {
		info = { state: 'offline', model: null, checkedAt: now, detail: (err as Error).message };
	}
	healthCache = info;
	return info;
}

/**
 * No Strata-style /health (404): an OpenAI-compatible server such as Ollama. Ready when GET <base>/models lists the
 * configured model (Ollama lists pulled models and loads one on the first request, so a cold first call is slower).
 */
async function modelsHealth(now: number): Promise<HealthInfo> {
	const res = await fetch(`${config.llm.baseUrl}/models`, { headers: headers(), signal: AbortSignal.timeout(4000) });
	const body = (await res.json().catch(() => ({}))) as { data?: { id?: string }[] };
	const ids = (body.data || []).map((m) => m.id).filter((id): id is string => typeof id === 'string');
	if (res.ok && ids.includes(config.llm.model)) return { state: 'ready', model: config.llm.model, checkedAt: now };
	return {
		state: 'offline',
		model: null,
		checkedAt: now,
		detail: res.ok ? `${config.llm.model} isn't on the server` : `HTTP ${res.status} from /models`,
	};
}

function headers(): Record<string, string> {
	const h: Record<string, string> = { 'Content-Type': 'application/json' };
	if (config.llm.apiKey) h.Authorization = `Bearer ${config.llm.apiKey}`;
	return h;
}

function isConnectionError(err: unknown): boolean {
	const e = err as { name?: string; message?: string; cause?: { code?: string } };
	if (e?.name === 'AbortError' || e?.name === 'TimeoutError') return false;
	const code = e?.cause?.code || '';
	return (
		/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|UND_ERR/.test(code) ||
		/fetch failed/i.test(e?.message || '')
	);
}

function timeoutSignal(signal?: AbortSignal): AbortSignal {
	const t = AbortSignal.timeout(config.llm.timeoutMs);
	return signal ? AbortSignal.any([signal, t]) : t;
}

/** Extra request fields for the configured thinking budget. */
export function reasoningParams(effort = config.llm.reasoningEffort): Record<string, unknown> {
	if (effort === 'none' || effort === 'off') return { chat_template_kwargs: { enable_thinking: false } };
	if (effort === 'low' || effort === 'medium' || effort === 'high') return { reasoning_effort: effort };
	return {};
}

async function post(body: unknown, signal: AbortSignal): Promise<Response> {
	let res: Response;
	try {
		res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
			method: 'POST',
			headers: headers(),
			body: JSON.stringify({ ...(body as object), ...reasoningParams() }),
			signal,
		});
	} catch (err) {
		if (isConnectionError(err)) {
			invalidateHealth();
			throw new LlmUnavailableError(`Strata is unreachable (${(err as Error).message})`);
		}
		if ((err as Error).name === 'TimeoutError')
			throw new LlmReplyError(`Strata did not finish within ${config.llm.timeoutMs / 1000}s`);
		throw err;
	}
	if (res.status === 502 || res.status === 503 || res.status === 504) {
		invalidateHealth();
		throw new LlmUnavailableError(`Strata answered HTTP ${res.status}`);
	}
	if (!res.ok) {
		const text = await res.text().catch(() => '');
		throw new LlmReplyError(`Strata answered HTTP ${res.status}: ${text.slice(0, 300)}`);
	}
	return res;
}

/** One non-streaming completion. Throws LlmReplyError on empty content, naming finish_reason. */
export async function complete(messages: ChatMessageIn[], opts: CompleteOptions = {}): Promise<CompleteResult> {
	if (!config.llm.enabled)
		throw new LlmUnavailableError('Summaries are off: BITTYBOOK_BASE_URL / BITTYBOOK_MODEL are not set');
	const release = await acquire(opts.priority ?? 10);
	const t0 = Date.now();
	try {
		const res = await post(
			{
				model: config.llm.model,
				messages,
				max_tokens: opts.maxTokens ?? 2000,
				temperature: opts.temperature ?? 0.3,
				stream: false,
			},
			timeoutSignal(opts.signal),
		);
		const data = (await res.json()) as {
			choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
			usage?: { completion_tokens?: number };
		};
		const choice = data.choices?.[0];
		const content = (choice?.message?.content || '').trim();
		const finishReason = choice?.finish_reason ?? null;
		const completionTokens = data.usage?.completion_tokens ?? null;
		if (!content) {
			throw new LlmReplyError(
				`Strata returned no content (finish_reason=${finishReason}, completion_tokens=${completionTokens}); the thinking may have used up max_tokens`,
			);
		}
		return { content, finishReason, ms: Date.now() - t0, completionTokens };
	} finally {
		release();
	}
}

export interface StreamHandlers {
	onReasoning?: () => void;
	onText: (delta: string) => void;
}

/** Streaming completion (chat). Resolves with the full text. */
export async function stream(
	messages: ChatMessageIn[],
	handlers: StreamHandlers,
	opts: CompleteOptions = {},
): Promise<string> {
	if (!config.llm.enabled)
		throw new LlmUnavailableError('Chat is off: BITTYBOOK_BASE_URL / BITTYBOOK_MODEL are not set');
	const release = await acquire(opts.priority ?? 0);
	try {
		if (opts.signal?.aborted) return '';
		const res = await post(
			{
				model: config.llm.model,
				messages,
				max_tokens: opts.maxTokens ?? 3000,
				temperature: opts.temperature ?? 0.3,
				stream: true,
			},
			timeoutSignal(opts.signal),
		);
		if (!res.body) throw new LlmReplyError('Strata returned no stream');
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buf = '';
		let full = '';
		let finishReason: string | null = null;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buf += decoder.decode(value, { stream: true });
			let nl: number;
			while ((nl = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, nl).trim();
				buf = buf.slice(nl + 1);
				if (!line.startsWith('data:')) continue;
				const payload = line.slice(5).trim();
				if (payload === '[DONE]') continue;
				try {
					const chunk = JSON.parse(payload) as {
						choices?: {
							delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
							finish_reason?: string | null;
						}[];
					};
					const c = chunk.choices?.[0];
					if (c?.finish_reason) finishReason = c.finish_reason;
					if (c?.delta?.reasoning_content || c?.delta?.reasoning) handlers.onReasoning?.();
					const delta = c?.delta?.content;
					if (delta) {
						full += delta;
						handlers.onText(delta);
					}
				} catch {
					// ignore keepalives / partial lines
				}
			}
		}
		if (!full.trim() && !opts.signal?.aborted) {
			throw new LlmReplyError(`Strata returned no answer (finish_reason=${finishReason})`);
		}
		return full;
	} finally {
		release();
	}
}

/** Test hook: reset lock + cache between tests. */
export function __resetLlmState(): void {
	busy = false;
	waiters.length = 0;
	healthCache = null;
}
