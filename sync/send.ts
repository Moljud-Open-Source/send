// node sync/send.ts [--commit]
//
// Updates this copy of Edge Send from Edge Send's repository. The brand in
// sandbox/public/label/ is kept; the rest of the app, the engine and the docs
// become the new version's.
//
// The lists below are everything this update writes; edit them to change what
// it touches. This file is yours: no update overwrites it. It refuses to run
// over uncommitted changes, shows every file that changes and asks before
// writing. Afterwards it runs npm install and npm run test (the full list is
// in redoma/sync/finish.ts). With --commit it also commits the result.
// .github/workflows/sync.yml runs it on GitHub when a web request asks for it.
import { update } from "../redoma/sync/update.ts";
import { SEND } from "./sources.ts";

await update({
  name: "Edge Send",
  source: SEND,
  version: "package.json",
  // Become exactly the source's. Anything you changed inside them is overwritten.
  replace: [
    "sandbox",
    "deps",
    "redoma",
    "edge-send",
    "docs",
    "README.md",
    "AGENTS.md",
    "CLAUDE.md",
    "SECURITY.md",
    "LICENSE",
    "LICENSE-BRAND.md",
    ".gitignore",
    "tsconfig.json",
    "package-lock.json",
  ],
  // Only files that are missing here are created: nothing is overwritten or deleted.
  addOnly: ["sandbox/public/label", ".github/workflows/sync.yml"],
  // package.json comes from the source, except these fields, which stay yours.
  keepFields: { "package.json": ["name", "packageManager", "redoma"] },
  // Never touched, whatever the lists above say. Add the paths you want to keep.
  never: [],
});
