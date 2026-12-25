import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Server tests never touch data/: each run gets a throwaway SQLite DB + data dir (migrated here,
 * before the test workers start, so they inherit the env), and Strata stays unconfigured.
 */
export default function setup() {
	const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'bittybook-test-'));
	process.env.BITTYBOOK_TEST_DIR = dir;
	process.env.BITTYBOOK_DATA_DIR = path.join(dir, 'data');
	process.env.DATABASE_URL = `file:${path.join(dir, 'test.db')}`;
	process.env.NODE_ENV = 'test';
	process.env.BITTYBOOK_BASE_URL = '';
	process.env.BITTYBOOK_MODEL = '';
	process.env.BITTYBOOK_API_KEY = '';
	execSync('npx prisma migrate deploy', { env: process.env, stdio: 'pipe' });
	return () => {
		fs.rmSync(dir, { recursive: true, force: true });
	};
}
