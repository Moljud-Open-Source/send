// `npm run update`: replace the engine with the newest one.
//
// The rule is simple: redoma/ (the engine) and deps/ (the contract) belong to
// Redoma, and an update replaces both folders whole with the ones in the
// template's repository. Anything edited inside them is overwritten. sandbox/
// and the project's own README.md, AGENTS.md and CLAUDE.md are never touched.
//
// It runs in two steps. The first, in the engine the project has today,
// downloads the new version with git and swaps the two folders. The second
// (`update finish`) runs from the code that was just copied in, so a new
// version decides what else it needs: the npm scripts and tsconfig.json at the
// root, `npm install` for its dependencies, the project's name in the fresh
// files, the restrict lock, and finally the same checks as `npm run test`.
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CLI, ROOT, fail, ok, run, say } from "./cli.ts";
import { ENGINE_FOLDER, PROJECT_TSCONFIG, engineVersion, isRestricted, projectName, projectScripts, readPackage, writePackage } from "./project.ts";
import { applyName } from "./rename.ts";
import { CLAUDE_SETTINGS, RECORD, writeAgentRules, writeRecord } from "./restrict.ts";

/** The folders an update replaces whole. */
export const REPLACED = [ENGINE_FOLDER, "deps"];
/** Everything an update may write, so everything that must be committed before it starts. */
const WRITTEN = [...REPLACED, "package.json", "package-lock.json", "tsconfig.json", "wrangler.jsonc", "restrict.lock.json", ".claude/settings.json"];

export function undoHint(): string {
  const tracked = WRITTEN.filter((path) => run("git", ["ls-files", "--", path]).stdout.trim() !== "");
  return `To undo the update: git checkout HEAD -- ${tracked.join(" ")} && git clean -fdq -- ${REPLACED.join(" ")} && npm install`;
}

/** Files the update would write that git sees as modified or untracked. */
export function uncommitted(): string[] {
  const status = run("git", ["status", "--porcelain", "--", ...WRITTEN]);
  if (status.code !== 0) fail("`npm run update` needs this folder to be a git repository: git is what lets you review and undo the update.", "Run `git init`, commit your work, then try again.");
  return status.stdout.split("\n").filter((line) => line.trim() !== "").map((line) => line.slice(3));
}

export interface Download {
  /** A temporary folder holding the new version. Delete it when done. */
  folder: string;
  commit: string;
}

/** Fetch one commit of the source repository into a temporary folder, without touching the project's own git history. */
export function download(source: { url: string; ref: string; label: string }): Download {
  // A local path (a fork on disk) is read from the project root, not from the temporary folder.
  const url = /^[a-z][a-z0-9+.-]*:\/\/|^[^/\\]+@[^/\\]+:/i.test(source.url) ? source.url : resolve(ROOT, source.url);
  const folder = mkdtempSync(join(tmpdir(), "redoma-update-"));
  const giveUp = (what: string, next: string): never => {
    rmSync(folder, { recursive: true, force: true });
    fail(what, next);
  };
  for (const step of [["init", "-q"], ["fetch", "-q", "--depth", "1", "--no-tags", url, source.ref], ["checkout", "-q", "FETCH_HEAD"]]) {
    const result = run("git", step, { cwd: folder });
    if (result.code !== 0) {
      const reason = result.stderr.trim().split("\n").pop() ?? "";
      giveUp(`Could not download Redoma from ${source.label}${reason ? `: ${reason}` : "."}`, "Check your connection (the address must be reachable from this machine) and run `npm run update` again.");
    }
  }
  for (const needed of [join(ENGINE_FOLDER, "cli.js"), "deps"]) {
    if (!existsSync(join(folder, needed))) giveUp(`${source.label} has no ${needed.split("\\").join("/")}: it is not a Redoma repository.`, "Check `redoma.updateFrom` in package.json, or remove it to update from the template.");
  }
  return { folder, commit: run("git", ["rev-parse", "HEAD"], { cwd: folder }).stdout.trim() };
}

/** Every file in a folder, relative to it, skipping node_modules. */
function listFiles(folder: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const walk = (directory: string): void => {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory).sort()) {
      if (entry === "node_modules") continue;
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) walk(path);
      else files.set(path.slice(folder.length + 1).split("\\").join("/"), readFileSync(path));
    }
  };
  walk(folder);
  return files;
}

/** What replacing the folders with the downloaded ones changes: "A path", "M path", "D path" lines. */
export function incoming(from: string): string[] {
  const lines: string[] = [];
  for (const folder of REPLACED) {
    const mine = listFiles(join(ROOT, folder));
    const theirs = listFiles(join(from, folder));
    for (const [path, content] of theirs) {
      const current = mine.get(path);
      if (!current) lines.push(`A ${folder}/${path}`);
      else if (!current.equals(content)) lines.push(`M ${folder}/${path}`);
    }
    for (const path of mine.keys()) if (!theirs.has(path)) lines.push(`D ${folder}/${path}`);
  }
  return lines;
}

/** Swap redoma/ and deps/ for the downloaded ones. A node_modules folder npm made inside them is left for npm. */
export function replaceFolders(from: string): void {
  for (const folder of REPLACED) {
    const target = join(ROOT, folder);
    if (existsSync(target)) {
      for (const entry of readdirSync(target)) if (entry !== "node_modules") rmSync(join(target, entry), { recursive: true, force: true });
    }
    cpSync(join(from, folder), target, { recursive: true });
  }
}

/**
 * Bring the few root files the engine owns in line with it: the npm scripts and the workspace in
 * package.json, and tsconfig.json. Also moves a project off the old layout, where the engine was
 * the npm package `redoma-engine` and its rules for agents lived in .agents/redoma.md.
 */
export function syncRootFiles(): string[] {
  const changes: string[] = [];
  const pkg = readPackage();
  const before = JSON.stringify(pkg);
  pkg.scripts = { ...pkg.scripts, ...projectScripts() };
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

  // The old layout. AGENTS.md and CLAUDE.md are the project's: only the path to the rules is changed in them.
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
  return changes;
}

/** Step two, run by the engine that was just copied in. */
export async function finishUpdate(previousVersion: string, commit: string): Promise<void> {
  const name = projectName();
  const restricted = isRestricted();
  const changes = syncRootFiles();

  say("Installing the engine's dependencies (npm install)...");
  const installed = run("npm", ["install", "--no-audit", "--no-fund"]);
  if (installed.code !== 0) {
    process.stderr.write(installed.stderr);
    fail("npm could not install the new engine's dependencies (see above).", `Check your connection and run \`npm install\`, then \`npm run test\`. ${undoHint()}`);
  }
  await applyName(name);
  if (restricted) {
    writeAgentRules();
    writeRecord();
  }

  const version = engineVersion();
  say(`Redoma ${previousVersion && previousVersion !== version ? `${previousVersion} → ` : ""}${version}${commit ? ` (${commit.slice(0, 7)})` : ""}.`);
  for (const line of changes) say(`  ${line}`);
  say("Checking your app against the new engine...");
  const tested = run(process.execPath, [CLI, "test"]);
  if (tested.code !== 0) {
    process.stderr.write(tested.stdout + tested.stderr);
    fail("The update is in place, but your app does not pass against it (see above).", `Adapt sandbox/ to the new deps/ and run \`npm run test\`. ${undoHint()}`);
  }
  const lockNote = restricted ? ` The restrict lock was refreshed (${[RECORD, CLAUDE_SETTINGS].map((path) => path.slice(ROOT.length + 1)).join(", ")}).` : "";
  ok(`Update complete and your app still passes.${lockNote} Review with \`git status\`, then commit: git add -A && git commit -m "Update Redoma"`);
}
