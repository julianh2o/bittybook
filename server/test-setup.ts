// Server test setup: refuse to run against a real database (global-setup points these at a temp dir).
if (!process.env.BITTYBOOK_TEST_DIR || !process.env.DATABASE_URL?.includes(process.env.BITTYBOOK_TEST_DIR)) {
	throw new Error('server tests must run through server/vitest.config.ts (temp DATABASE_URL missing)');
}
