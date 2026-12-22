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

Organizations copy Edge Send, put their brand in the label folder and publish it. The scripts in `sync/` bring new versions to those copies. They run under Node, not in the sandbox; `npm run check -w redoma` checks their types.

- `node sync/send.ts` updates Edge Send, from the address in `sync/sources.ts` (by default `https://github.com/Moljud-Open-Source/send.git#main`). The script lists everything it writes: it never overwrites the label folder or `sync/`, and it overwrites everything else that comes from Edge Send, this file included, unless the path is in the script's `never` list. Say so when a user of a copy asks for a change outside the label folder.
- `node sync/redoma.ts` updates only the Redoma engine (`redoma/` and `deps/`).
- `sync/` belongs to each copy: an update never overwrites it. A change made to these scripts here reaches a copy only as a difference the update shows.
- `edge-send/cli.js` only lets a copy's last `npm run update` finish. Remove the folder in the version after this one.
- Never run either script. They are the user's call.

## Never commit secrets or personal data

No passwords, keys, tokens or real people's data, in code, tests or examples. This repository is public.
