# BittyBook

Drill-down ebook summaries. Upload an EPUB and read a short summary of the whole book; every bullet
opens into the part it summarizes, and you can keep opening until you reach the book's own text.
Ask the book questions in a chat that cites the parts it used.

## How it works
- **Ingest** (`server/ingest/`): unzip the EPUB, read OPF metadata, cover, nav/NCX table of contents and
  spine. Boilerplate (copyright, contents, index, notes, Gutenberg license) is dropped.
- **Tree** (`server/pipeline/outline.ts`, `passages.ts`, `group.ts`): TOC entries become nodes; text is
  packed into ~600-900 word passages; wide nodes get intermediate groups (max 6 children), single-child
  chains collapse.
- **Summaries** (`server/pipeline/summarize.ts`, `queue.ts`, `server/llm.ts`): bottom-up on Strata,
  one call at a time from a persistent SQLite queue. Each parent bullet records which child it
  summarizes. While Strata's `/health` isn't loaded the queue waits; raw text is readable immediately.
- **Chat** (`server/api/chat.ts`): top of the outline + keyword-matched passages (SQLite FTS5 in
  `data/search.db`), streamed over SSE, with `[#node]` citations that open the outline.
- **Reader** (`src/pages/Book.tsx`): inline outline, `?open=` URL state, breadcrumbs, keyboard
  (↑ ↓ → ← Enter, `o` = original), original-text pane, chat drawer / bottom sheet.

## Setup
* `cp .env.example .env` and fill in `BITTYBOOK_API_KEY` (Strata key)
* `yarn` to install dependencies
* `yarn dev` runs the API (2999) and the client (2998)

## Checks
`yarn format && yarn lint && yarn typecheck && yarn test && yarn build`

Debug the tree for any EPUB: `npx tsx server/scripts/dump-outline.ts book.epub [--text]`.
Server tests use a temp DB; set `BITTYBOOK_TEST_EPUB=/path/to/book.epub` to also check a real book.
