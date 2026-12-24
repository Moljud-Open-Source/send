# Redoma: rules for agents

This project is built with Redoma. This file belongs to the engine: an update replaces the whole `redoma/` folder, so project-specific instructions go in the root `AGENTS.md`, which is the project's.

A TypeScript web server for Cloudflare Workers and Linux. The app lives in a sandbox and reaches the outside world only through `deps`. The user may not be a programmer: keep changes small and explain them plainly.

## Map

- `sandbox/` is the app: `main.ts` (entry point), any modules you add, `public/` (static frontend), `*.test.ts` (tests).
- `deps/` is the contract: types and documentation for everything the app can use. No logic.
- `redoma/` is the engine: it implements `deps/`, runs the app and provides every `npm run` command (each one runs `node redoma/cli.js <command>`). An update replaces `redoma/` and `deps/` whole with the newest version from the template's repository.
- `sync/` holds the update scripts, one per source (`sync/redoma.ts` updates the engine), and `sync/sources.ts`, where each one downloads from. Each script lists everything its update writes. The folder is the user's: no update overwrites it.

## Reading order

1. `deps/index.ts`, then the `deps/` file for the capability you need. Its comments are the API documentation.
2. `sandbox/`, to see what the app already does.
3. `redoma/README.md` (the manual), only for questions about commands.

Open other files in `redoma/` only when those did not answer the question, and then only the one file you need. The engine is implementation detail: reading it spends tokens and changes nothing about what the sandbox can do.

## Where to write

Only in `sandbox/`. Never edit `redoma/` or `deps/`: they belong to the engine, and an update overwrites them, so any edit there is lost. Never edit `sync/` either unless the user asks: it decides what an update overwrites and where it downloads code from. Changes to the engine are made in the template's repository, only when the user explicitly asks. The root `README.md`, `AGENTS.md` and `CLAUDE.md` are the project's own: edit them when the user asks. `tsconfig.json` and the `scripts` and `workspaces` of `package.json` belong to the engine, and an update rewrites them (`sync/redoma.ts` says exactly what). `wrangler.jsonc` is generated: when `npm run test` updates it, commit it too.

## Secrets: always ask, never assume

Never set, change, remove or read a secret value, and never ask the user to paste one into the chat. When a task involves a secret, stop before writing code that depends on it:

1. Explain what the secret is for and get explicit approval.
2. Ask how they publish: Git connected in the Cloudflare dashboard, or `npm run deploy` from a terminal. Many users have no CLI configured, and the steps differ.
3. Write the code with `deps.secrets.get("NAME")`, then give them the steps: `npm run secret set NAME` on their machine (they type the value at a hidden prompt), and, if they publish through Git, also the dashboard: Workers & Pages → the Worker → Settings → Variables and Secrets → Add, type "Secret".

Do not run or suggest a CLI login on your own. Why: beginners get lost when keys appear or change without their knowledge, and an app that works locally but fails once published, because the secret exists only on their machine, is the most common way that happens.

## Finishing

- Run `npm run test` before reporting work as done.
- Deploy only when asked. For Git-connected users a push is a deploy.
- Never run a script in `sync/` (`node sync/redoma.ts` and the like). Updating is the user's call. The same goes for starting the Sync workflow (`.github/workflows/sync.yml`), which runs those scripts on GitHub.

## Restrict mode

If a gate blocks something (an import, a global, an edit outside `sandbox/`), tell the user what was blocked and why. Do not work around it.

## Working on the engine itself

Only when the user explicitly asks, and only in the template's repository. `deps/` is the contract: keep it backwards compatible unless the user asks otherwise. Before reporting engine work as done, run `npm run check -w redoma` and `npm run selftest -w redoma`. Every push to the template's main branch reaches every project on its next update.
