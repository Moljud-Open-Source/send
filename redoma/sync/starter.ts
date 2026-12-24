// The sync/ folder a Redoma project starts with. The template's own sync/
// holds exactly these files (the self-test checks it), and a project that
// still has the old `npm run update` gets them written on its last run of it.
export const STARTER: Record<string, string> = {
  "sync/sources.ts": `// Where each update downloads from: a git repository and, after "#", a branch,
// a tag or a commit. This file is yours: no update overwrites it. To follow a
// fork, or to stay on one version, edit the address here.
export const REDOMA = "https://github.com/Moljud-Open-Source/Redoma.git#main";
`,
  "sync/redoma.ts": `// node sync/redoma.ts [--commit]
//
// Updates the Redoma engine. The lists below are everything this update
// writes; edit them to change what it touches. This file is yours: no update
// overwrites it. It refuses to run over uncommitted changes, shows every file
// that changes and asks before writing. Afterwards it runs npm install and
// npm run test (the full list is in redoma/sync/finish.ts). With --commit it
// also commits the result. .github/workflows/sync.yml runs it on GitHub when
// a web request asks for it.
import { update } from "../redoma/sync/update.ts";
import { REDOMA } from "./sources.ts";

await update({
  name: "Redoma",
  source: REDOMA,
  version: "redoma/package.json",
  // Become exactly the source's. Anything you changed inside them is overwritten.
  replace: ["redoma", "deps", "tsconfig.json"],
  // Only created when missing: the workflow that runs this update on GitHub.
  addOnly: [".github/workflows/sync.yml"],
  // package.json stays yours, except these fields, which come from the source.
  takeFields: { "package.json": ["scripts", "workspaces"] },
  // Never touched, whatever the lists above say.
  never: ["sandbox"],
});
`,
};
