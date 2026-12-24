# Instructions for Claude in this project

This file points to the documents to read before touching a given part of the site.

## Before working on the home page, read its document

`docs/HOME_PAGE.md` holds the research the page was built on, the decisions made about it, and what is left for the chat stage. What is written there as a decision is not reopened unless asked.

## Before designing a page a customer sees, read the design book

`docs/DESIGN.md` holds the site's look rules, as written from the home page: colors, type, bands, cards, actions and motion. A new page or a page that changes is checked against its last part. The admin screens are not part of it.

## Which tests run for a change

`pnpm exec vitest related <changed files> --run` selects the tests that reach the changed files through imports. The tests that read source files as text are outside that selection: they are the `*.test.ts` files in `tests/` that call `readFileSync` or `readdirSync`, and they run with every change under `src/`.
