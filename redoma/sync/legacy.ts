// `node redoma/cli.js update`: what is left of the old `npm run update`.
//
// Updates are now the scripts in sync/ (see sync/redoma.ts). A project that
// still has the old command runs it one last time: its old engine copies this
// one in and calls `update finish`, which lands here and moves the project to
// sync/. It also moves a project off the older layout, where the engine was
// the npm package `redoma-engine` (see redoma/README.md).
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT, fail, refuseSudo, say } from "../tools/cli.ts";
import { ENGINE_FOLDER, PROJECT_TSCONFIG, projectScripts, readPackage, writePackage } from "../tools/project.ts";
import { finish } from "./finish.ts";
import { STARTER } from "./starter.ts";

if (process.argv[2] !== "finish") fail("`npm run update` is now a script in sync/.", "Run `node sync/redoma.ts` to update the engine.");
refuseSudo();

const changes: string[] = [];
const pkg = readPackage();
const before = JSON.stringify(pkg);
// The old command, and where it downloaded from, which moves to sync/sources.ts.
const scripts: Record<string, string> = { ...pkg.scripts, ...projectScripts() };
if (scripts.update === `node ${ENGINE_FOLDER}/cli.js update`) delete scripts.update;
pkg.scripts = scripts;
const updateFrom = typeof pkg.redoma?.updateFrom === "string" ? pkg.redoma.updateFrom.trim() : "";
if (pkg.redoma) delete pkg.redoma.updateFrom;
if (!pkg.workspaces?.includes(ENGINE_FOLDER)) pkg.workspaces = [...(pkg.workspaces ?? []), ENGINE_FOLDER];
for (const field of ["dependencies", "devDependencies"] as const) {
  if (!pkg[field]?.["redoma-engine"]) continue;
  delete pkg[field]["redoma-engine"];
  if (Object.keys(pkg[field]).length === 0) delete pkg[field];
}
if (JSON.stringify(pkg) !== before) {
  writePackage(pkg);
  changes.push("M package.json (npm scripts, engine folder)");
}

const tsconfig = join(ROOT, "tsconfig.json");
if (!existsSync(tsconfig) || readFileSync(tsconfig, "utf8") !== PROJECT_TSCONFIG) {
  writeFileSync(tsconfig, PROJECT_TSCONFIG);
  changes.push("M tsconfig.json");
}

for (const [path, content] of Object.entries(STARTER)) {
  if (existsSync(join(ROOT, path))) continue;
  mkdirSync(dirname(join(ROOT, path)), { recursive: true });
  const text = path === "sync/sources.ts" && updateFrom ? content.replace(/"https:[^"]+"/, JSON.stringify(updateFrom)) : content;
  writeFileSync(join(ROOT, path), text);
  changes.push(`A ${path}`);
}

// The layout before redoma/. AGENTS.md and CLAUDE.md are the project's: only the path to the rules is changed in them.
const oldRules = join(ROOT, ".agents", "redoma.md");
if (existsSync(oldRules)) {
  rmSync(oldRules);
  if (readdirSync(join(ROOT, ".agents")).length === 0) rmSync(join(ROOT, ".agents"), { recursive: true });
  changes.push("D .agents/redoma.md (the rules for agents are now redoma/AGENTS.md)");
}
for (const file of ["AGENTS.md", "CLAUDE.md"]) {
  const path = join(ROOT, file);
  if (!existsSync(path)) continue;
  const text = readFileSync(path, "utf8");
  const moved = text.split(".agents/redoma.md").join(`${ENGINE_FOLDER}/AGENTS.md`);
  if (moved !== text) {
    writeFileSync(path, moved);
    changes.push(`M ${file} (path to the rules for agents)`);
  }
}

for (const line of changes) say(`  ${line}`);
say("`npm run update` is gone: from now on, update the engine with `node sync/redoma.ts`.");
await finish({ name: "Redoma", previous: process.argv[3] ?? "", version: `${ENGINE_FOLDER}/package.json`, commit: process.argv[4] ?? "", after: [], commitWhenDone: false });
