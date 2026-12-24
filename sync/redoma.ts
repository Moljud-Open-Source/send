// node sync/redoma.ts [--commit]
//
// Updates only the Redoma engine, to the newest Redoma. sync/send.ts
// already brings the engine version Edge Send was tested with; this script
// goes ahead of it, and is mainly for whoever maintains Edge Send.
//
// The lists below are everything this update writes; edit them to change what
// it touches. This file is yours: no update overwrites it. It refuses to run
// over uncommitted changes, shows every file that changes and asks before
// writing. Afterwards it runs npm install and npm run test (the full list is
// in redoma/sync/finish.ts). With --commit it also commits the result.
import { update } from "../redoma/sync/update.ts";
import { REDOMA } from "./sources.ts";

await update({
  name: "Redoma",
  source: REDOMA,
  version: "redoma/package.json",
  // Become exactly the source's. Anything you changed inside them is overwritten.
  replace: ["redoma", "deps", "tsconfig.json"],
  // Only created when missing: the workflow that runs the updates on GitHub.
  addOnly: [".github/workflows/sync.yml"],
  // package.json stays yours, except these fields, which come from the source.
  takeFields: { "package.json": ["workspaces"] },
  // Never touched, whatever the lists above say.
  never: ["sandbox"],
});
