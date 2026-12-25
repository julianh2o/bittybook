export type BookStatus =
	| 'ingesting'
	| 'ingest_failed'
	| 'processing'
	| 'waiting'
	| 'summaries_off'
	| 'ready'
	| 'failed';

export interface Progress {
	total: number;
	done: number;
	failed: number;
	pending: number;
	percent: number;
}

export interface Book {
	id: number;
	title: string;
	author: string | null;
	description: string | null;
	blurb: string | null;
	hasCover: boolean;
	status: BookStatus;
	error: string | null;
	wordCount: number;
	createdAt: string;
	progress: Progress | null;
	etaSeconds: number | null;
}

export type NodeKind = 'book' | 'part' | 'chapter' | 'section' | 'group' | 'passage';

export interface Bullet {
	text: string;
	child: number | null;
}

export interface OutlineNode {
	id: number;
	parentId: number | null;
	ord: number;
	depth: number;
	kind: NodeKind;
	title: string;
	headline: string | null;
	bullets: Bullet[];
	status: 'pending' | 'done' | 'failed';
	error: string | null;
	wordCount: number;
}

export interface TreeResponse {
	book: Book;
	nodes: OutlineNode[];
}

export type StrataState = 'off' | 'ready' | 'loading' | 'offline';

export interface AppStatus {
	llm: { enabled: boolean; model: string | null; host: string | null };
	strata: StrataState;
	strataModel: string | null;
	running: { bookId: number; nodeId: number; since: number } | null;
	lastError: string | null;
	secondsPerCall: number | null;
}

export interface Passage {
	id: number;
	title: string;
	rawHtml: string | null;
	wordCount: number;
}

export interface ChatMessage {
	id: number;
	role: 'user' | 'assistant';
	content: string;
	citations: number[];
	scopeNodeId: number | null;
	createdAt: string;
}
