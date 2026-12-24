# Edge Send

Scheduled HTTPS requests. You register a request (address, headers, body) and Edge Send delivers it at the chosen time, tries again when it fails and, if it recurs, repeats it: every 2 hours, every day, every week. One send may hold [several requests](docs/api.md#several-requests), to different addresses, all made at the same time in each run. A send may have a [condition](docs/api.md#condition): another request, asked first, with the answer expected of it (a range of status, comparisons of headers and of the body): the send goes out when the answer is the expected one or, for an alert, when it is not, which is how sends are chained to what happens elsewhere. It has an API for services and a panel for people.

Edge Send **keeps no users, passwords, sessions or API tokens**. All of that comes from [Chancela](https://github.com/Moljud-Open-Source/Chancela), the organization's user directory: someone who signs in to Chancela is signed in here too. On every request Edge Send asks Chancela who is calling, so being deactivated, losing a permission or having a token revoked takes effect at once.

It is built on [Redoma](https://github.com/Moljud-Open-Source/Redoma) and runs on Cloudflare Workers or on a Linux server. The panel and the API's messages are in Portuguese; the documentation is in English.

## Documentation

| You want to | Read |
|---|---|
| Install Edge Send | [Setup](#setup), below |
| Know who may do what | [Who may do what](#who-may-do-what-administrators-of-chancela-readall-and-writeall) |
| Register sends and call the API from a service | [docs/api.md](docs/api.md) |
| Know how it works inside, and its limits | [How it works](#how-it-works) and [Limits](#limits) |
| Know what is protected and what is your responsibility | [SECURITY.md](SECURITY.md) |
| Get the newest version of Edge Send | [Updating](#updating), below |
| Run, test or publish from a terminal | [On your computer](#on-your-computer) and [redoma/README.md](redoma/README.md) |

## Who may do what: administrators of Chancela, `readAll` and `writeAll`

Edge Send reads two things from Chancela: whether the person is an **administrator or the root of Chancela**, and its own two props, **`readAll`** and **`writeAll`**. Edge Send defines the props in Chancela by itself (it sends its schema before its first question), and a Chancela administrator ticks them per user, under this app, in Chancela's panel. Nothing else is written there.

| In Chancela | What the person or service does here |
|---|---|
| Administrator or root of Chancela | Everything, whatever the props say |
| `writeAll` | Everything too: registers, edits, pauses, resumes and deletes sends, and registers, replaces and deletes credentials. Includes `readAll` |
| `readAll` | Sees every send, its history and the names of the credentials. Changes nothing |
| Neither, and not an administrator or the root | Does not get in. The front page explains why |

- There is no other level: nothing is only for administrators. The rule is the [Moljud Auth Standard](https://github.com/Moljud-Open-Source/Moljud-Auth-Specs).
- A prop counts only with the boolean value `true`. The text `"true"` and the number `1` give nothing.
- Without identification the answer is 401; without the permission, 403, saying which prop is missing; with Chancela out of reach, 503.
- Sends are not separated by owner: everyone with access sees all of them. Each one records who registered it (`created_by`).
- The value of a header or of a credential never comes back, to anyone: the API and the panel show `********`.
- Public, without signing in: only the static files (`/assets/` and `/label/`), the signed-out page (`/saiu`) and the front page, which sends to Chancela's sign-in or shows the setup steps (the names of what is missing, never a value).

**Coming from the old permissions?** `role` and the `edge-send.*` props mean nothing here anymore. For each person or service account, `role` = `administrador` becomes administrator of Chancela or `writeAll`; `edge-send.editAll` becomes `writeAll`; `edge-send.readAll` becomes `readAll`.

## Setup

1. **Create your repository.** On [Edge Send's page on GitHub](https://github.com/Moljud-Open-Source/send), press **Fork** (public) or **Use this template** → **Create a new repository** (private). Both can be updated the same way (see [Updating](#updating)).

2. **Put your brand in `sandbox/public/label/`.** This is the only folder you change: updates never overwrite it. It comes with Moljud's brand, which is not open source: to redistribute Edge Send as your own product, replace all of it (see [License](#license)).
   - `label.json`: the name (page titles, notices) and the short tag shown next to the logo;
   - `theme.css`: the colors and the fonts, for the light and the dark theme;
   - `logo.svg` (for light backgrounds), `logo-dark.svg` (for dark backgrounds) and `favicon.svg`.

3. **In Chancela** (you need a running [Chancela](https://github.com/Moljud-Open-Source/Chancela)), create an app, name it (for example "Edge Send") and copy the credential (`chk_…`), which is shown only once. Then, in the app:
   - in *Sites of this app*, write the address of Edge Send, such as `https://send.yourcompany.com`. Without it Chancela sends nobody back here;
   - tick **Allow personal API tokens**: services call the API with them.

4. **Create the Worker.** In the [Cloudflare dashboard](https://dash.cloudflare.com): **Workers & Pages** → **Create application** → **GitHub** → pick your repository. For the project name, use the `name` written in `wrangler.jsonc`. Leave the build command empty, keep the deploy command it suggests, and press **Save and Deploy**.

5. **Set the settings.** In the Worker: **Settings** → **Variables and Secrets** → **Add**, each with type **Secret**:

   | Name | Value |
   |---|---|
   | `CHANCELA_URL` | the address of Chancela, such as `https://chancela.yourcompany.com` |
   | `CHANCELA_API_KEY` | the credential from step 3 |
   | `PUBLIC_ORIGIN` (optional) | the address people open in the browser, only when it just forwards to the Worker (see [Behind another domain](#behind-another-domain)) |

   Press **Deploy** to apply them. While something is missing, the front page shows these steps and says what is missing.

6. **Tick the permissions** of each person and service account, in Chancela's users. `readAll` and `writeAll` appear under this app once someone opens Edge Send with the settings in place. Administrators and the root of Chancela need nothing ticked.

From then on, every push to the main branch publishes the new version. The settings stay.

To call the API from a service, create its token as described in [docs/api.md](docs/api.md#tokens-for-services).

## How it works

- **One database per send** is the source of truth: it holds the whole request (headers and body), the state and the history. On Cloudflare each database is a Durable Object.
- **One alarm per send** is the next thing it has to do: an attempt or, once it has finished, its own deletion.
- **The index** is a single database with one row per send, for the list, the filters and the search. It never receives headers or bodies. Each change is written to the send's own database first and to the index after; if the index fails, the send goes on correctly and the index catches up the next time the send wakes up.
- **The panel** is the front page: the list with search and filters, the credentials, the form to register and edit (with the same rules as the API; dates are typed in the browser's time zone) and the page of each send, with pause, resume, edit, delete and the history. “Exportar schema”, in the list and on the page of a send, downloads its definition as a JSON file (header values are not in it, as everywhere else); “Importar JSON”, in the form of a new send, fills the form from such a file, or from the body of a `POST /sends`, for the person to check and register. “Importar disparos em lote”, in the list, takes a JSON file that is a list of such definitions (`[{…}, {…}]`, up to 200) and registers them all at once, each as a `POST /sends`: one that is refused does not stop the others, an id that already exists is left as it is, and the panel says what happened to each. A header with the masked value of an export is refused there: write the value or, better, a credential (`{{NAME}}`). Whoever only has `readAll` sees everything and changes nothing.

**Retention.** The history keeps 30 days of attempts. A send in a final state (`concluido` or `falho`) deletes itself, history included, 30 days after it ended. Active recurring sends and paused ones are never deleted on their own; only their history expires.

## Limits

- **If Chancela is down, nobody gets in and the API answers 503.** Sends already registered keep going out: they do not depend on Chancela.
- **Delivery is at least once.** In rare cases the same attempt may arrive twice; the [headers of each delivery](docs/api.md#what-the-destination-receives) let the destination recognize it.
- **The index is one database of up to 10 GB**, enough for a few million sends at the same time. Beyond that it has to be split.
- Pausing or deleting while a request is in flight does not interrupt it: it finishes, and nothing else is scheduled.
- There is no recurrence by cron expression or by time zone ("every working day", "the 5th of each month"), and no separation of sends by owner.

## Behind another domain

Edge Send tells Chancela its own address, and by default that is the address the server sees. When people reach it through a domain that only forwards to it (a proxy in front of the `workers.dev` address), the two differ and Chancela refuses the site. Set `PUBLIC_ORIGIN` to the address people open, such as `https://send.yourcompany.com` (only the site, nothing after it), and register that same address in the app's sites in Chancela. A domain attached to the Worker itself (**Settings** → **Domains & Routes**) does not need this.

## On your computer

Needs [Node.js](https://nodejs.org) 22.18 or newer.

```bash
npm install
```

```bash
npm run test
```

```bash
npm run dev
```

`npm run dev` needs the settings on your machine too: run `npm run secret set NAME` for each one; the value is typed at a hidden prompt and stored in `.dev.vars`, which Git ignores. Your Chancela app must list `http://localhost:3000` among its sites. Publishing from a terminal and running as a Linux service are in [redoma/README.md](redoma/README.md).

## Updating

New versions of Edge Send are published in [its repository](https://github.com/Moljud-Open-Source/send). On a computer, in your repository's folder, with everything committed:

```bash
node sync/send.ts
```

It downloads the newest Edge Send, lists every file that will change, asks you to confirm, applies it and checks that the app still passes. Then commit and push; if you publish through Git, the push publishes the new version. To have the update commit for you when the checks pass:

```bash
node sync/send.ts --commit
```

`sync/send.ts` is a short file in your copy, and it is the complete list of what the update writes. Open it to see what an update touches, and edit it to change that:

- **Kept:** your brand in `sandbox/public/label/` (when a new version adds a file there, it is only added if you do not have it), everything in `sync/`, the project's name and settings in `package.json`, `wrangler.jsonc`, and your settings in Cloudflare.
- **Replaced:** what the script lists under `replace`: the app, the engine (`redoma/`, `deps/`), the docs and the root files such as this README. A change you made there is overwritten. To protect a file or folder, add it to `never` in the script.
- **Where from:** Edge Send's main branch. To follow another repository, branch, tag or commit, edit the address in `sync/sources.ts`.
- **Undo, before committing:** `git checkout HEAD -- . && git clean -fdq && npm install`.

Each Edge Send version brings the version of [Redoma](https://github.com/Moljud-Open-Source/Redoma), the engine it runs on, that it was tested with. To move only the engine to the newest Redoma there is a separate script, `node sync/redoma.ts`; it is mainly for whoever maintains Edge Send.

**A copy that still has `npm run update`** runs it one last time. It brings this version, moves the copy to `sync/` and removes the old command. If you had `edge-send.keep` in `package.json`, add those paths to `never` in `sync/send.ts`.

### Updating on GitHub, with a web request

Your copy has a workflow, `.github/workflows/sync.yml`, that runs the same update on GitHub and commits it when the app passes, so no one has to be at a terminal. In a fork, open the **Actions** tab once and enable workflows. Then start it in **Actions** → **Sync** → **Run workflow**, or from anywhere with a request:

```bash
curl -X POST https://api.github.com/repos/OWNER/REPOSITORY/dispatches \
  -H "Authorization: Bearer TOKEN" -H "Accept: application/vnd.github+json" \
  -d '{"event_type":"sync"}'
```

`TOKEN` is a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with **Contents: Read and write** on your repository only. To get a pull request to review instead of a commit, send `{"event_type":"sync","client_payload":{"pull_request":true}}`. An update whose checks fail pushes nothing. The request runs `sync/send.ts`; `"script":"redoma"` in `client_payload` runs `sync/redoma.ts` instead. The options are in [redoma/README.md](redoma/README.md#updating-on-github).

A copy made before this workflow gets it by running `node sync/send.ts` once on a computer, after adding `".github/workflows/sync.yml"` to `addOnly` in that script (the update shows you the line).

## Where things are

`sandbox/` is the app. `main.ts` connects everything. `validate.ts` is the contract of a send. `store.ts` is where it lives (the database of each send, and the index). `runner.ts` is what happens when the alarm rings: deliver, try again, repeat. `routes.ts` is the API of the sends and `credentials.ts` the one of the credentials, with the swap of `{{NAME}}`. `chancela.ts` is the only file that talks to Chancela, and `auth.ts` finds out who makes each request. `label.ts` reads the brand from `public/label/`. `pages.ts` serves the pages, and `public/assets/` has the panel's scripts and style. `app.test.ts` holds the tests.

`sync/` holds the update scripts. `deps/` and `redoma/` are the [Redoma](https://github.com/Moljud-Open-Source/Redoma) engine.

## License

The code is open source, under the [MIT license](LICENSE).

The brand in `sandbox/public/label/` (name, tag, colors, logos and icon) belongs to Moljud and is not under the MIT license: see [LICENSE-BRAND.md](LICENSE-BRAND.md). To redistribute Edge Send as your own product, proprietary or white-label, replace everything in that folder with your own brand.
