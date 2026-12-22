# Edge Send

This project is built with Redoma. Its rules for agents are in `redoma/AGENTS.md`: read and follow them before doing anything. The rules below are Edge Send's and come on top of them.

## The project

- The documentation is the root `README.md`, `docs/api.md` (the contract of a send and the API) and `SECURITY.md`. `sandbox/main.ts` has the map of the files.
- Documentation, code and comments are in English. The panel and the API's messages are in Portuguese, and so are the states of a send (`agendado`, `executando`, `concluido`, `falho`, `pausado`): they are part of the API and are stored, so changing them breaks whoever calls it.
- **Users and API tokens live in [Chancela](https://github.com/Moljud-Open-Source/Chancela), never here.** Every request is checked there (`sandbox/chancela.ts` is the only file that talks to it).
- **Permissions** follow the [Moljud Auth Standard](https://github.com/Moljud-Open-Source/Moljud-Auth-Specs): an administrator or the root of Chancela and `writeAll` do everything, `readAll` only reads, nothing else exists. Only the boolean `true` grants. The app sends its own schema (`SCHEMA` in `sandbox/chancela.ts`). Do not add a `role`, a prefixed flag or an operation only for administrators.

## The brand lives in `sandbox/public/label/`

- `label.json`, `theme.css`, `logo.svg`, `logo-dark.svg` and `favicon.svg` are the brand. Code reads them through `sandbox/label.ts`; never write a brand name, color or logo anywhere else.
- In this repository the folder holds Moljud's brand, which is not under the MIT license (`LICENSE-BRAND.md`): never copy it into code, docs or anything outside that folder.

## Updates

Organizations copy Edge Send, put their brand in the label folder and publish it. `edge-send/` holds the commands that bring new versions to those copies. They run under Node, not in the sandbox; check their types with `npx tsc -p edge-send/tsconfig.json`.

- `npm run update` updates Edge Send, from `package.json` → `edge-send.updateFrom` or, by default, `https://github.com/Moljud-Open-Source/send.git#main`. It never overwrites the label folder; it overwrites everything else that comes from Edge Send, this file included, unless the path is listed in `package.json` → `edge-send.keep`. Say so when a user of a copy asks for a change outside the label folder.
- `npm run update-redoma` updates only the Redoma engine (`redoma/` and `deps/`).
- Never run either of them. They are the user's call.

## Never commit secrets or personal data

No passwords, keys, tokens or real people's data, in code, tests or examples. This repository is public.
