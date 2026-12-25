import { useEffect, useRef, useState } from 'react';
import { api } from '../utils/client';
import type { AppStatus } from '../types/book';

/**
 * Run `fn` now and then every `intervalMs` (re-armed after each run, so slow calls never stack).
 * Returns a `refresh` to run it immediately.
 */
export function usePolling(fn: () => Promise<void> | void, intervalMs: number): () => void {
	const fnRef = useRef(fn);
	const intervalRef = useRef(intervalMs);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const alive = useRef(true);
	const runRef = useRef<() => Promise<void>>(async () => {});

	useEffect(() => {
		fnRef.current = fn;
		intervalRef.current = intervalMs;
	});

	useEffect(() => {
		alive.current = true;
		const run = async () => {
			if (timer.current) clearTimeout(timer.current);
			try {
				await fnRef.current();
			} catch {
				// callers surface their own errors
			}
			if (alive.current) timer.current = setTimeout(() => void runRef.current(), intervalRef.current);
		};
		runRef.current = run;
		void run();
		return () => {
			alive.current = false;
			if (timer.current) clearTimeout(timer.current);
		};
	}, []);

	const [refresh] = useState(() => () => void runRef.current());
	return refresh;
}

/** Server + Strata status, refreshed every 15 s. */
export function useAppStatus(): AppStatus | null {
	const [status, setStatus] = useState<AppStatus | null>(null);
	usePolling(async () => {
		setStatus(await api.status());
	}, 15_000);
	return status;
}
