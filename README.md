<!-- redoma:template-readme: this page presents the template. `npm run rename` replaces it with a starting README for your project, and from then on the file is yours. -->
<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/main/redoma/assets/logo-dark.svg">
  <img src="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/main/redoma/assets/logo-light.svg" alt="Redoma" width="300">
</picture>

**A bell jar for your web server.**<br>
A TypeScript template for Cloudflare Workers and Linux, built to be driven by AI coding agents.

<a href="LICENSE"><img src="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/main/redoma/assets/badge-license.svg" alt="license: MIT" height="24"></a>
<a href="package.json"><img src="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/main/redoma/assets/badge-node.svg" alt="node: 22.18 or newer" height="24"></a>
<a href="wrangler.jsonc"><img src="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/main/redoma/assets/badge-runtime.svg" alt="runtime: Cloudflare Workers" height="24"></a>
<a href="package.json"><img src="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/main/redoma/assets/badge-dependencies.svg" alt="runtime dependencies: 0" height="24"></a>

</div>

<br>

<br>

*Redoma* is Portuguese for a glass bell jar. Your app lives inside it, in the `sandbox/` folder, and you (or your AI agent) write only there. Everything else, from the local server to publishing on Cloudflare, is handled for you.

A project has three folders:

| Folder | What it is | Whose |
|---|---|---|
| `sandbox/` | Your app. | Yours. Nothing ever overwrites it. |
| `deps/` | The contract: everything your app can use, documented. | Redoma's. Updates replace it. |
| `redoma/` | The engine: every command, the local server, publishing. | Redoma's. Updates replace it. |

- **Ready in minutes.** Install, name it, run it. No accounts or dashboards needed to start.
- **Databases, files, scheduled jobs and secrets built in.** Nothing to configure.
- **Publish your way.** Connect the repository to Cloudflare and push, or run one command.
- **Or run it on your own Linux server**, with one command.
- **Made for AI agents.** They get clear rules, and you can lock them inside `sandbox/`.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/main/redoma/assets/diagram-dark.svg">
  <img src="https://raw.githubusercontent.com/Moljud-Open-Source/Redoma/main/redoma/assets/diagram-light.svg" alt="Your app in sandbox/ sits under a bell jar and reaches the outside world only through deps/." width="760">
</picture>
</p>

## Before you start

- [Node.js](https://nodejs.org) 22.18 or newer (the LTS version is fine).
- [Git](https://git-scm.com) and a GitHub account.
- A free [Cloudflare](https://dash.cloudflare.com/sign-up) account, only when you want to publish.

## 1. Create your project

On this page, press **Use this template** → **Create a new repository**. Give it a name; it can be private. Then copy it to your computer and open a terminal in its folder:

```bash
git clone https://github.com/YOUR-USER/YOUR-REPOSITORY.git
```

```bash
cd YOUR-REPOSITORY
```

<details>
<summary>Without the GitHub button</summary>

```bash
git clone --depth 1 https://github.com/Moljud-Open-Source/Redoma.git my-app
```

```bash
cd my-app && rm -rf .git && git init
```

</details>

## 2. Install

```bash
npm install
```

Redoma itself is already in your project, in the `redoma/` folder. This downloads the tools it uses (Wrangler, TypeScript) from npm. It takes a few seconds; there is nothing to configure.

## 3. Give it a name

```bash
npm run rename my-app
```

Use lowercase letters, digits and dashes. Do it now: it is also the name of your app on Cloudflare, and renaming later creates a new, empty app.

## 4. Run it

```bash
npm run dev
```

Open the address it prints (usually http://localhost:3000). You will see the example app, a small link shortener. Leave it running: the page reloads every time you save a file.

Now make it yours: change the files in `sandbox/`, or ask your AI agent to. The folder `deps/` describes everything the app can use; your agent knows to read it.

Before you call a change done, check it:

```bash
npm run test
```

`✓ All good` means it is ready.

> [!WARNING]
> The example app has no login: anyone who can open a published copy can use it. Add your own access control before you put anything private in it.

## 5. Publish to Cloudflare

Pick one way. You can switch later.

**A. From GitHub (recommended, no terminal login)**

1. Commit and push your project to GitHub.
2. In the [Cloudflare dashboard](https://dash.cloudflare.com), open **Workers & Pages** → **Create application** → **GitHub**, and pick your repository.
3. Use the same project name you gave `npm run rename`. Leave the build command empty and keep the suggested deploy command.
4. Press **Save and Deploy**. The page shows your app's address when it is done.

From then on, every push to your main branch publishes the app.

**B. From your terminal**

```bash
npm run deploy
```

The first time, it opens the browser so you can log in to Cloudflare.

## 6. Secrets (API keys)

When your app needs an API key, store it with:

```bash
npm run secret set NAME
```

You type the value at a hidden prompt. If you publish from GitHub (way A), also add it in the dashboard: **Workers & Pages** → your app → **Settings** → **Variables and Secrets** → **Add** → type **Secret**. Never paste a key into a chat with an AI agent.

## 7. Update Redoma

New versions of Redoma come from this repository too. To get the newest:

```bash
npm run update
```

It downloads the newest Redoma from this repository, shows what will change, asks you to confirm, replaces the `redoma/` and `deps/` folders with the new ones, and checks that your app still works afterwards. Anything you changed inside `redoma/` or `deps/` is overwritten. Your app in `sandbox/` and your own `README.md`, `AGENTS.md` and `CLAUDE.md` are never touched. When it finishes, commit the changes:

```bash
git add -A && git commit -m "Update Redoma"
```

If you publish from GitHub, push and Cloudflare uses the new version from then on.

<details>
<summary>Stay on a specific version</summary>

Simply do not run `npm run update`: the engine your project uses is the one committed in `redoma/`. To update to a specific version instead of the newest, add the address and a commit id or tag from [this repository's history](https://github.com/Moljud-Open-Source/Redoma/commits/main) to `package.json`:

```json
"redoma": { "restrict": false, "updateFrom": "https://github.com/Moljud-Open-Source/Redoma.git#COMMIT" }
```

Then run `npm run update`. Remove `updateFrom` to follow the newest version again. A fork points it at its own repository.

</details>

<details>
<summary>Undo an update</summary>

Before you commit it:

```bash
git checkout HEAD -- redoma deps package.json package-lock.json tsconfig.json wrangler.jsonc && git clean -fdq -- redoma deps && npm install
```

</details>

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Run the app on your computer. |
| `npm run test` | Check that everything works. |
| `npm run deploy` | Publish to Cloudflare from the terminal. |
| `npm run rename NAME` | Rename the project. |
| `npm run secret set NAME` | Save an API key (also `secret list` and `secret remove NAME`). |
| `npm run update` | Get the newest version of Redoma (replaces `redoma/` and `deps/`). |
| `npm run service:install` | Run the app as a service on your own Linux server. |
| `npm run restrict on` | Lock the app and your AI agent inside `sandbox/`. |

The [manual](redoma/README.md) has every command and option, the Linux server setup, restrict mode and the known limits.

## Something went wrong?

- **"This project needs Node.js 22.18 or newer"**: install the current LTS from [nodejs.org](https://nodejs.org) and run the command again.
- **`npm run update` cannot download Redoma**: your computer must be able to reach github.com. Check your connection, proxy or firewall, then try again.
- **"The project's tools are not installed yet"**: run `npm install` first.
- **A Cloudflare build fails on `npm ci` with "out of sync"**: your npm is newer than Cloudflare's. Add your npm version to `package.json` as `"packageManager": "npm@<version>"` (see `npm --version`).
- **Anything else**: every command says what went wrong and what to do next. Read the last lines it prints, or ask your AI agent to.

## License

[MIT](LICENSE). The license covers the template. Your own app is yours.
