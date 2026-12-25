import { getApiBaseUrl } from './api';
import type { AppStatus, Book, ChatMessage, Passage, TreeResponse } from '../types/book';

export class ApiError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

async function request<T>(path: string, init?: Parameters<typeof fetch>[1]): Promise<T> {
	const res = await fetch(`${getApiBaseUrl()}/api${path}`, init);
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new ApiError(res.status, (body as { error?: string }).error || `Request failed (${res.status})`);
	return body as T;
}

export const api = {
	status: () => request<AppStatus>('/status'),
	books: () => request<{ books: Book[] }>('/books').then((r) => r.books),
	book: (id: number) => request<{ book: Book }>(`/books/${id}`).then((r) => r.book),
	tree: (id: number) => request<TreeResponse>(`/books/${id}/tree`),
	deleteBook: (id: number) => request<{ ok: boolean }>(`/books/${id}`, { method: 'DELETE' }),
	retryBook: (id: number) => request<{ retried: number }>(`/books/${id}/retry`, { method: 'POST' }),
	retryNode: (id: number) => request<{ retried: number }>(`/nodes/${id}/retry`, { method: 'POST' }),
	original: (nodeId: number) =>
		request<{ node: { id: number; title: string }; passages: Passage[] }>(`/nodes/${nodeId}/original`),
	chat: (bookId: number) => request<{ messages: ChatMessage[] }>(`/books/${bookId}/chat`).then((r) => r.messages),
	clearChat: (bookId: number) => request<{ ok: boolean }>(`/books/${bookId}/chat`, { method: 'DELETE' }),
};

export const coverUrl = (bookId: number) => `${getApiBaseUrl()}/api/books/${bookId}/cover`;

export interface UploadResult {
	books: Book[];
	rejected: { name: string; reason: string }[];
}

/** Upload EPUBs with progress (XHR, since fetch has no upload progress). */
export function uploadBooks(files: File[], onProgress: (fraction: number) => void): Promise<UploadResult> {
	return new Promise((resolve, reject) => {
		const form = new FormData();
		for (const f of files) form.append('files', f, f.name);
		const xhr = new XMLHttpRequest();
		xhr.open('POST', `${getApiBaseUrl()}/api/books`);
		xhr.upload.onprogress = (e) => {
			if (e.lengthComputable) onProgress(e.loaded / e.total);
		};
		xhr.onload = () => {
			let body: unknown = {};
			try {
				body = JSON.parse(xhr.responseText);
			} catch {
				body = {};
			}
			const b = body as UploadResult & { error?: string };
			if (xhr.status >= 200 && xhr.status < 300) resolve({ books: b.books ?? [], rejected: b.rejected ?? [] });
			else if (b.rejected?.length) resolve({ books: [], rejected: b.rejected });
			else reject(new ApiError(xhr.status, b.error || `Upload failed (${xhr.status})`));
		};
		xhr.onerror = () => reject(new ApiError(0, 'Upload failed: the server could not be reached'));
		xhr.send(form);
	});
}

export interface ChatStreamHandlers {
	onUser: (m: ChatMessage) => void;
	onStatus: (state: string) => void;
	onText: (delta: string) => void;
	onDone: (m: ChatMessage) => void;
	onError: (message: string) => void;
}

/** POST a question and read the SSE answer stream. */
export async function askBook(
	bookId: number,
	question: string,
	scopeNodeId: number | null,
	h: ChatStreamHandlers,
	signal?: AbortSignal,
): Promise<void> {
	let res: Response;
	try {
		res = await fetch(`${getApiBaseUrl()}/api/books/${bookId}/chat`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ question, scopeNodeId }),
			signal,
		});
	} catch (err) {
		if ((err as Error).name !== 'AbortError') h.onError('The server could not be reached');
		return;
	}
	if (!res.ok || !(res.headers.get('content-type') || '').includes('text/event-stream')) {
		const body = (await res.json().catch(() => ({}))) as { error?: string };
		h.onError(body.error || `Request failed (${res.status})`);
		return;
	}
	const reader = res.body?.getReader();
	if (!reader) return h.onError('No answer stream');
	const decoder = new TextDecoder();
	let buf = '';
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buf += decoder.decode(value, { stream: true });
			let idx: number;
			while ((idx = buf.indexOf('\n\n')) >= 0) {
				const raw = buf.slice(0, idx);
				buf = buf.slice(idx + 2);
				let event = 'message';
				let data = '';
				for (const line of raw.split('\n')) {
					if (line.startsWith('event:')) event = line.slice(6).trim();
					else if (line.startsWith('data:')) data += line.slice(5).trim();
				}
				if (!data) continue;
				const payload = JSON.parse(data);
				if (event === 'user') h.onUser(payload as ChatMessage);
				else if (event === 'status') h.onStatus((payload as { state: string }).state);
				else if (event === 'text') h.onText((payload as { delta: string }).delta);
				else if (event === 'done') h.onDone(payload as ChatMessage);
				else if (event === 'error') h.onError((payload as { error: string }).error);
			}
		}
	} catch (err) {
		if ((err as Error).name !== 'AbortError') h.onError('The answer stream was interrupted');
	}
}
