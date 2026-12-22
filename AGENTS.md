# edge-send

This project is built with Redoma. Its rules for agents are in `redoma/AGENTS.md`: read and follow them before doing anything.

This file is yours: add your project's own instructions below. `npm run update` never touches it.

## Project notes

`sandbox/LEIAME.md` is the guide for people; `sandbox/main.ts` has the map of the files.

- **Users and API tokens live in Chancela, never here.** Every request is checked there (`sandbox/chancela.ts` is the only file that talks to it).
- **Permissions** follow the [Moljud Auth Standard](https://github.com/Moljud-Open-Source/Moljud-Auth-Specs): an administrator or the root of Chancela and `writeAll` do everything, `readAll` only reads, nothing else exists. Only the boolean `true` grants. The app sends its own schema (`SCHEMA` in `sandbox/chancela.ts`). Do not add a `role`, a prefixed flag or an operation only for administrators.
- **The brand lives only in `sandbox/public/label/`** and is read by `sandbox/label.ts`. No name, color or logo of Moljud goes anywhere else in the interface.
- `npm run update` (code in `edge-send/`) updates the product itself from `main`, keeping the brand. It is for copies of this repository, never for this one.
- User-facing text is in Portuguese; code and comments are in English.
