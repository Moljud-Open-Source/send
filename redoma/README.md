<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img src="assets/logo-light.svg" alt="Redoma" width="240">
</picture>

</div>

# Redoma manual

The manual for the commands of [Redoma](https://github.com/Moljud-Open-Source/Redoma). It lives in `redoma/README.md` of every project, next to the engine it describes.

## What is where

A project has three folders:

- `sandbox/` is your app, and the only place an agent writes by default. `main.ts` is the entry point, `public/` holds the static frontend (plain HTML, CSS and JavaScript), and tests sit next to the code as `*.test.ts`. Nothing ever overwrites it.
- `deps/` is the contract: type declarations with documentation and examples for everything the app can use. There is no `docs/` folder; these files are the docs. It belongs to Redoma: an update (`node sync/redoma.ts`) replaces it.
- `redoma/` is the engine: the code behind every `npm run` command (`cli.js` and `commands/`), the checks and the local runtime (`tools/`), the Worker that Cloudflare runs (`worker/`), its own test (`selftest/`) and this manual. It belongs to Redoma: an update replaces it whole. You should never need to open it.

And a few files at the root:

- `package.json` holds the project's name, maps every `npm run` command to `node redoma/cli.js <command>`, and lists `redoma/` as an npm workspace, so `npm install` installs the engine's dependencies (Wrangler, TypeScript) from `redoma/package.json`. `package-lock.json` pins their exact versions.
- `wrangler.jsonc` is generated (see below). `tsconfig.json` points at the engine's TypeScript settings.
- `README.md`, `AGENTS.md` and `CLAUDE.md` are yours. The update never touches them. The engine's rules for AI agents are in `redoma/AGENTS.md`, which `CLAUDE.md` and `AGENTS.md` point to.

## Step by step

### 1. Create your repository

On GitHub, open [the template](https://github.com/Moljud-Open-Source/Redoma) and press **Use this template** → **Create a new repository** (leave "Include all branches" off). It can be private. Clone it to your computer and open a terminal in its folder.

### 2. Install and name it

```bash
npm install
```

It installs the engine's dependencies (Wrangler, TypeScript) from npm. The engine itself is already in `redoma/`.

```bash
npm run rename my-app
```

`rename` puts your project's name everywhere it is needed. The first time, it also swaps the template's `README.md` for a short starting page for your project and puts the name in the title of `AGENTS.md`; both files are yours to rewrite. Use lowercase letters, digits and dashes. Do it now: renaming a published app later creates a new, empty one.

### 3. Run it on your computer

```bash
npm run dev
```

It uses the first free port from 3000 upward and prints the address. It reloads when you save a file in `sandbox/`. Stop it with Ctrl+C. What the app stores goes to the `.data/` folder.

### 4. Check your work

```bash
npm run test
```

It checks types, runs the restrict gates if the lock is on, and runs the tests in `sandbox/` against the real local runtime. If it prints `✓ All good`, the work is ready. Agents run this before they say they are done.

### 5. Publish to Cloudflare

There are two ways. Pick one; you can switch later.

**A. Connect the repository in the dashboard (no command line login)**

1. Push your repository to GitHub.
2. In the [Cloudflare dashboard](https://dash.cloudflare.com), open **Workers & Pages** and select **Create application**.
3. Select **GitHub**, authorize Cloudflare if it asks, and pick your repository.
4. For the project name, type the same name you gave `npm run rename`. Leave the build command empty and keep the deploy command it suggests (`npm run deploy` or `npx wrangler deploy`; both work).
5. Select **Save and Deploy**. When it finishes, the page shows your app's address.

From then on, every push to your main branch publishes the app. Cloudflare installs the engine's dependencies with `npm ci` (the versions `package-lock.json` pins) and runs the same checks as `npm run deploy` before it deploys, so a push that would fail `npm run test` on types or on the restrict lock is not published.

**B. From your terminal**

```bash
npm run deploy
```

The first time, it opens a browser so you can log in to Cloudflare. Then it checks the app, publishes it and prints the address. For unattended use, set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment instead of logging in.

To check everything without publishing (no login needed):

```bash
npm run deploy:check
```

A free Cloudflare account is enough. One exception: an app that uses `files` needs R2 turned on for the account (dashboard → **R2** → finish the one-time setup). Apps that do not use `files` need nothing.

### 6. Secrets

A secret is an API key or token your app needs. The app reads it with `deps.secrets.get("NAME")`. You set it; an agent never does.

```bash
npm run secret set NAME
```

It asks for the value at a hidden prompt (it never appears on screen, in your shell history or in a chat), saves it on this machine, and tells you exactly where else it went.

A secret has to be set in each place the app runs:

| Where the app runs | How to set the secret there |
|---|---|
| Your computer (`npm run dev`) | `npm run secret set NAME` |
| Cloudflare, published from your terminal | The same command sends it to Cloudflare too when the terminal is logged in. It says so. |
| Cloudflare, published through Git | In the dashboard: **Workers & Pages** → your app → **Settings** → **Variables and Secrets** → **Add** → type **Secret** → enter the name and value → **Deploy** |
| A Linux server | `npm run secret set NAME` on that server |

Secrets added in the dashboard stay there through every later deploy, from either way of publishing. Tests never use real secrets; each test supplies its own made-up values.

```bash
npm run secret list
```

```bash
npm run secret remove NAME
```

`list` shows names only, never values. If the app asks for a secret that is not set, the error names the secret and repeats these instructions.

### 7. Update the engine

```bash
node sync/redoma.ts
```

Updates are short scripts in the `sync/` folder of your project, one per source. `sync/redoma.ts` is the engine's, and it is the complete list of what the update writes:

| In the script | What it means |
|---|---|
| `replace` | Files and folders that become exactly the source's. Anything you changed inside them is overwritten, and files the source no longer has are deleted. |
| `addOnly` | Only files that are missing are created. Nothing is overwritten or deleted. |
| `takeFields` | A JSON file that stays yours, except the named fields, which come from the source. |
| `keepFields` | A JSON file that comes from the source, except the named fields, which stay yours. |
| `never` | Never touched, even inside a `replace` folder. `sync/` itself is always here. |
| `after` | Commands run once the files are written. |

It refuses to run while anything is uncommitted, so git can always undo it. It downloads the source with git, shows every file that changes, and asks you to confirm. Then the new engine finishes the job, the same way for every script (`redoma/sync/finish.ts`): `npm install`, your project's name back in `package-lock.json` and `wrangler.jsonc`, the restrict lock refreshed if it is on, and `npm run test`. Run it yourself; agents are told not to.

```bash
node sync/redoma.ts --commit
```

With `--commit`, an update whose checks pass is committed as one commit, which `git revert HEAD` undoes. Without it, review with `git status` and commit yourself.

`sync/` is yours: no update overwrites it. To leave a path alone, add it to `never`. Where each update downloads from is in `sync/sources.ts`: a git address and, after `#`, a branch, tag or commit.

```ts
export const REDOMA = "https://github.com/OWNER/REPOSITORY.git#BRANCH-TAG-OR-COMMIT";
```

When a new version of the source changes its own copy of the script, the update shows you the difference and keeps using yours.

#### Updating on GitHub

`.github/workflows/sync.yml` runs the scripts of `sync/` in GitHub Actions, so a web request can update a project. It starts from the **Actions** tab (**Sync** → **Run workflow**) or from a `repository_dispatch` request, sent with a token that has **Contents: Read and write** on the repository:

```bash
curl -X POST https://api.github.com/repos/OWNER/REPOSITORY/dispatches \
  -H "Authorization: Bearer TOKEN" -H "Accept: application/vnd.github+json" \
  -d '{"event_type":"sync","client_payload":{"script":"redoma","pull_request":false}}'
```

| In `client_payload` | What it means |
|---|---|
| `script` | The script of `sync/` to run, without `.ts`. `"all"` runs every one, `sync/redoma.ts` last. Left out: every script except `sync/redoma.ts`, or `sync/redoma.ts` when it is the only one. A copy of a product follows the product, which brings the engine it was tested with. |
| `pull_request` | `true` pushes the update to the branch `sync/update` and opens a pull request, instead of committing to the default branch. The repository has to allow it: **Settings** → **Actions** → **General** → **Allow GitHub Actions to create and approve pull requests**. |

The workflow runs `redoma/sync/action.ts`, which runs each script with `--ci --commit`: the script does not ask for confirmation, because the request that started the run is the confirmation, and it commits only when `npm run test` passes. A script that fails stops the run and nothing is pushed. `--ci` is refused outside GitHub Actions. The run's summary lists what was updated.

The workflow file is the project's, like `sync/`: `sync/redoma.ts` only creates it when it is missing (`addOnly`). GitHub does not let a workflow push changes to workflow files, so keep `.github/workflows` out of `replace`. A fork has workflows turned off until its owner enables them in the **Actions** tab. Whoever holds a token for several copies updates them all by sending the same request to each one.

To undo an update before committing it:

```bash
git checkout HEAD -- . && git clean -fdq && npm install
```

#### Moving from `npm run update`

A project that still has `npm run update` runs it one last time. It brings this engine, which writes `sync/sources.ts` and `sync/redoma.ts` (carrying over `redoma.updateFrom` from `package.json`) and removes the `update` script.

#### Moving from the layout without `redoma/`

Projects created before this layout have no `redoma/` folder: their engine was the npm package `redoma-engine`, installed from the `engine` branch, and the rules for agents were in `.agents/redoma.md`. Its `npm run update` still installs from the old branch, so move once by hand. Commit your work first, then in the project's folder:

```bash
git clone --depth 1 https://github.com/Moljud-Open-Source/Redoma.git ../redoma-new
```

```bash
rm -rf redoma deps && cp -r ../redoma-new/redoma ../redoma-new/deps . && rm -rf ../redoma-new
```

```bash
node redoma/cli.js update finish
```

The last command removes the `redoma-engine` dependency, adds the `redoma/` workspace and the new scripts to `package.json`, rewrites `tsconfig.json`, writes `sync/`, deletes `.agents/redoma.md`, changes the path to the rules in your `AGENTS.md` and `CLAUDE.md` (and nothing else in them), runs `npm install` and checks your app. If you run the Linux service, install it again (`npm run service:install`) so it starts the engine from its new place. Commit everything.

### 8. Run it on your own Linux server

The same app runs on a Linux machine with systemd, with all its data on that machine's disk.

```bash
npm run service:install
```

It installs a service on port 3000 that restarts on failure and starts on boot. Give a port (`npm run service:install 8080`) or a range to take the first free port in it (`npm run service:install 3000:3100`).

```bash
npm run service:status
```

```bash
npm run service:remove
```

To have the server follow your repository, install the watcher. Every 60 seconds (or the number you give) it pulls new commits and restarts the service:

```bash
npm run watcher:install
```

```bash
npm run watcher:remove
```

Things to know:

- No `sudo` is involved. If you run a command with `sudo` by mistake it refuses, because root-owned files in the project would break every later command. To keep the service running after you log out, one administrator command may be needed once; `service:install` prints it if so.
- The service listens on all network interfaces over plain HTTP. For HTTPS, put a reverse proxy (Caddy, nginx) or a Cloudflare Tunnel in front of it. A proxy on the same machine is trusted to report the visitor's address and `https`.
- Secrets are not in the repository. Set them on the server too.
- For a private repository, the server needs its own access to it (a deploy key) for the watcher to pull.

## Where your data lives

- On Cloudflare: databases are SQLite-backed Durable Objects, pending alarms are Durable Objects too, and files are in an R2 bucket named after your app. All are created automatically.
- On your computer and on a Linux server: everything is in the `.data/` folder inside the project. **That folder is what you back up.** Stop the service before copying it. `.data/` and the secrets file `.dev.vars` are never committed.

## Restrict mode

By default the sandbox is open: it may import npm packages, and agents are only *asked* to stay inside `sandbox/`. Locking it is your decision.

```bash
npm run restrict on
```

```bash
npm run restrict status
```

```bash
npm run restrict off
```

With the lock on:

1. **Imports.** `dev`, `test`, `deploy`, Cloudflare's builds and the Linux service refuse sandbox code that imports anything other than files in `sandbox/` and `deps/`. Dynamic `import()`, `require`, `eval`, `new Function`, `.constructor` tricks and `globalThis`/`self` are refused too.
2. **Globals.** Every global the sandbox touches is checked against the list in `deps/globals.ts`. There is no `fetch`, no `process`, no bindings: only the JavaScript language, that list, and `deps`.
3. **The agent.** Claude Code is denied edits to `redoma/` (the engine), `node_modules/`, `deps/`, the root configuration, the update scripts in `sync/`, its own settings and the lock itself, and denied running the `restrict` and `secret` commands and the scripts in `sync/`.

`restrict off` asks for confirmation at a terminal, so an agent cannot switch it off. `restrict status` also tells you if a protected file changed since you locked, the installed engine included. The fingerprints are kept in `restrict.lock.json`; commit it.

Be clear about what this is: **a strong guardrail, not a security boundary.** An agent with unrestricted shell access can still change files with ordinary shell commands, outside Claude Code's edit tools. Other agents ignore Claude Code's settings entirely; only gates 1 and 2 cover them. If you need a real boundary, use the operating system: run the agent in a container or virtual machine that only mounts `sandbox/` for writing, as a separate user without write permission to the rest of the project, or with your agent's own OS-level sandbox (Claude Code has one for shell commands).

## Known limitations

- **No login.** There is no authentication capability in this version. Anything you publish is public until you build access control into your app.
- **Linux runs Cloudflare's local runtime.** The service runs the same Worker under `workerd` through Wrangler, which Cloudflare documents for development and testing. Redoma puts its own front door before it and never exposes the runtime's maintenance endpoints, but expect roughly 300 MB of memory, and treat it as a single-machine setup.
- **Cloudflare's free plan.** 100,000 requests a day, 10 ms of CPU per request and per cron run (waiting on a database or the network is free), 50 outbound `http` calls per request, 5 GB of database storage. An app that uses `cron` takes one of the account's five Cron Triggers.
- **Databases.** Integers beyond ±2^53 lose precision when read. There are no `BEGIN`/`COMMIT`; use `batch`. Each database is limited to 10 GB.
- **Cron.** Minute precision, UTC. A run that fails is not retried, and minutes missed while the app was down are not made up.
- **Alarms.** One pending alarm per key. A ring whose handler fails is tried again a few times, seconds apart, and then dropped, so a handler can run more than once for the same ring. Alarms set while the app was down ring when it comes back.
- **Files.** Need R2 enabled on the Cloudflare account. `list` returns at most 1000 entries.
- **Renaming is a new identity.** After `rename`, a published app becomes a new app with empty data, and local data stays under the old name.
- **Preview deployments for other branches** are not set up; only the production branch is covered.
- **`wrangler.jsonc` is generated.** Do not edit it. Custom domains and similar settings are made in the Cloudflare dashboard and survive deploys.
- **If a Cloudflare build fails on `npm ci` with "out of sync"**, your npm is newer than the builder's. Add your npm version to `package.json` as `"packageManager": "npm@<version>"`.
- Developed and tested on Linux. The service commands are Linux-only.

## Commands

| Command | What it does |
|---|---|
| `npm run rename NAME` | Rename the project everywhere it is named. |
| `npm run dev` | Run locally on the first free port from 3000 and print the address. |
| `npm run test` | Check types, run the restrict gates if on, run the sandbox tests. |
| `npm run deploy` | Check, publish to Cloudflare, print the address. |
| `npm run deploy:check` | Check and build only. Publishes nothing. |
| `npm run secret set NAME` | Store a secret on this machine and, when logged in, on Cloudflare. |
| `npm run secret list` | Show secret names. Never values. |
| `npm run secret remove NAME` | Delete a secret. |
| `npm run restrict on` / `off` / `status` | Lock the app into `sandbox/`, unlock it, or inspect the lock. |
| `node sync/redoma.ts` | Replace `redoma/` and `deps/` with the newest version and check the app against it. Add `--commit` to commit the result. The **Sync** workflow runs it on GitHub. |
| `npm run service:install [PORT or FROM:TO]` | Install the app as a systemd service (default port 3000). |
| `npm run service:remove` | Remove the service. |
| `npm run service:status` | Show whether it runs, its port and recent log lines. |
| `npm run watcher:install [SECONDS]` | Pull new commits and restart the service every SECONDS (default 60). |
| `npm run watcher:remove` | Remove the watcher. |

Every command prints one line when it succeeds. When it fails it says what went wrong, where, and what to do next. Full tool output is kept in `.wrangler/redoma/` for whoever needs it.

Every command is also `node redoma/cli.js <command>`: the `npm run` scripts are shortcuts to it.

## Changing the engine

The engine is developed in the template's repository, in its `redoma/` folder on the `main` branch; the rest of that repository is the starting project every new project copies.

```bash
git clone https://github.com/Moljud-Open-Source/Redoma.git
```

```bash
cd Redoma && npm install
```

- Everything is TypeScript with erasable syntax only, run by Node directly: there is no build step. The one exception is `cli.js`, plain JavaScript so that an old Node gets a clear message instead of a crash.
- `commands/` holds one file per `npm run` command, `tools/` what they share (checks, local runtime, Linux service), `sync/` the code behind the update scripts. `worker/` is bundled by Wrangler; it imports the project's app as `redoma:app`, a name the generated `wrangler.jsonc` maps to `sandbox/main.ts`.
- `deps/` at the root is the contract the engine implements. Keep it backwards compatible.
- `npm run check -w redoma` type-checks the engine. `npm run selftest -w redoma` builds a throwaway project with a copy of `redoma/` and a fixture app that uses every capability, and drives every command there. Run both before pushing.

Every push to `main` is a new engine for every project that runs `node sync/redoma.ts`.

## License

[MIT](LICENSE). The license covers the template and this engine. Your own app is yours.
