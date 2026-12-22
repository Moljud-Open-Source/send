// npm run update
// Bring this copy of Edge Send up to date with Edge Send's repository (or the
// one in package.json → `edge-send.updateFrom`), keeping the organization's
// brand in sandbox/public/label/.
//
// What an update does to each part of the project:
// - sandbox/, deps/, redoma/, edge-send/ and docs/ become exactly the new
//   version's, except sandbox/public/label/: there only files that are
//   missing here are added, and nothing is overwritten or deleted.
// - Every other file of the new version (README.md, SECURITY.md, AGENTS.md...)
//   is written over the one here. Files only this project has, outside those
//   folders, are left alone.
// - package.json is merged: the new version's, with this project's `name`,
//   `packageManager`, `redoma` and `edge-send` settings kept.
// - package-lock.json is the new version's, with this project's name.
// - wrangler.jsonc stays: `npm run test` regenerates it at the end.
// - Paths listed in package.json → `edge-send.keep` are never touched.
//
// It refuses to run over uncommitted changes, shows what changes and asks
// first. `update finish` is the second step, run from the code that was just
// copied in: npm install, the restrict lock, and the same checks as `npm run test`.
//
// The Redoma engine comes along with Edge Send: each Edge Send version brings
// the Redoma version it was tested with. `npm run update-redoma` is the
// command that follows Redoma itself.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { LABEL, ROOT, confirmByTyping, fail, ok, readPackage, refreshRestrictLock, requireProject, requireTerminal, run, say, type PackageJson } from "./tools.ts";

const DEFAULT_SOURCE = "https://github.com/Moljud-Open-Source/send.git#main";
/** Folders that become exactly the new version's (except the label). */
const REPLACED = ["sandbox", "deps", "redoma", "edge-send", "docs"];
/** Left by the layout before Redoma moved into redoma/: removed when found. */
const RETIRED = ["engine", "scripts", ".agents/redoma.md", ".claude/rules/redoma.md"];
/** Handled on their own, never copied as they are. */
const SPECIAL = ["package.json", "package-lock.json", "wrangler.jsonc"];
/** Old Redoma settings in package.json that no longer mean anything. */
const RETIRED_SETTINGS = ["template", "preflight"];

const under = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);

function undoHint(): string {
  return `To undo it: git checkout HEAD -- . && git clean -fdq -- ${REPLACED.join(" ")} && npm install`;
}

if (process.argv[2] === "finish") {
  await finish(process.argv[3] ?? "", process.argv[4] ?? "");
  process.exit(0);
}

requireProject();
const status = run("git", ["status", "--porcelain"]);
if (status.code !== 0) fail("`npm run update` needs this folder to be a git repository: git is what lets you review and undo the update.", "Run `git init`, commit your work, then try again.");
const dirty = status.stdout.split("\n").filter((line) => line.trim() !== "");
if (dirty.length > 0) {
  process.stderr.write("✗ Not updating: these files have changes that are not committed, and the update could overwrite them:\n");
  for (const line of dirty.slice(0, 20)) process.stderr.write(`  ${line.slice(3)}\n`);
  if (dirty.length > 20) process.stderr.write(`  ...and ${dirty.length - 20} more\n`);
  process.stderr.write("→ Commit them (or discard them), then run `npm run update` again.\n");
  process.exit(1);
}
requireTerminal("Updating Edge Send", "it replaces most of the project, so a person has to confirm it.");

const mine = readPackage();
const keep = [LABEL, ...(Array.isArray(mine["edge-send"]?.keep) ? mine["edge-send"].keep : [])].map((path) => String(path).replace(/^\.?\/+|\/+$/g, ""));
const kept = (path: string): boolean => keep.some((folder) => under(path, folder));

const source = updateSource(mine);
say(`Downloading Edge Send from ${source.label}...`);
const folder = download(source);
const cleanUp = (): void => rmSync(folder, { recursive: true, force: true });
const theirs = readPackage(join(folder, "package.json"));
const commit = run("git", ["rev-parse", "HEAD"], folder).stdout.trim();

// Work out every write and delete before touching anything.
const writes = new Map<string, Buffer | string>();
const lines: string[] = [];
const local = (path: string): Buffer | undefined => (existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path)) : undefined);
const incoming = new Set(run("git", ["ls-files", "-z"], folder).stdout.split("\0").filter(Boolean));

for (const path of [...incoming].sort()) {
  if (SPECIAL.includes(path)) continue;
  const current = local(path);
  const content = readFileSync(join(folder, path));
  if (under(path, LABEL)) {
    if (!current) writes.set(path, content);
    continue;
  }
  if (kept(path)) continue;
  if (!current || !current.equals(content)) writes.set(path, content);
}

const merged = mergePackage(mine, theirs);
const mergedText = `${JSON.stringify(merged, null, 2)}\n`;
if (!kept("package.json") && local("package.json")?.toString("utf8") !== mergedText) writes.set("package.json", mergedText);
if (!kept("package-lock.json") && incoming.has("package-lock.json")) {
  const lock = JSON.parse(readFileSync(join(folder, "package-lock.json"), "utf8")) as { name?: string; version?: string; packages?: Record<string, { name?: string; version?: string }> };
  // npm writes the root package's name and version in the lock: this project's name, the new version.
  lock.name = merged.name;
  lock.version = merged.version;
  if (lock.packages?.[""]) Object.assign(lock.packages[""], { name: merged.name, version: merged.version });
  const lockText = `${JSON.stringify(lock, null, 2)}\n`;
  if (local("package-lock.json")?.toString("utf8") !== lockText) writes.set("package-lock.json", lockText);
}

const tracked = run("git", ["ls-files", "-z", "--", ...REPLACED, ...RETIRED]).stdout.split("\0").filter(Boolean);
const deletes = tracked.filter((path) => !incoming.has(path) && !kept(path));

for (const [path] of [...writes].sort(([a], [b]) => a.localeCompare(b))) lines.push(`${local(path) ? "M" : "A"} ${path}`);
for (const path of deletes) lines.push(`D ${path}`);

if (lines.length === 0) {
  cleanUp();
  say(`Already up to date: Edge Send ${mine.version ?? ""} (${commit.slice(0, 7)}) is the newest on ${source.label}.`);
  process.exit(0);
}

say(`Edge Send here: ${mine.version ?? "unknown"}. Newest: ${theirs.version ?? "unknown"} (${commit.slice(0, 7)}).`);
say(`${lines.length} file${lines.length === 1 ? "" : "s"} change (M changed, A added, D deleted):`);
for (const line of lines.slice(0, 30)) say(`  ${line}`);
if (lines.length > 30) say(`  ...and ${lines.length - 30} more`);
say(`Your brand in ${LABEL}/ is kept${keep.length > 1 ? `, and so is everything in package.json → edge-send.keep (${keep.slice(1).join(", ")})` : ""}. Anything else you changed in the files above is overwritten.`);
if (!(await confirmByTyping("Apply the update?", "update"))) {
  cleanUp();
  fail("Cancelled. Nothing was changed.");
}

for (const [path, content] of writes) {
  mkdirSync(dirname(join(ROOT, path)), { recursive: true });
  writeFileSync(join(ROOT, path), content);
}
for (const path of deletes) {
  rmSync(join(ROOT, path), { force: true });
  pruneEmpty(dirname(path));
}
cleanUp();

// From here on the new Edge Send is in place: let its own code finish the job.
const finished = spawnSync(process.execPath, [join(ROOT, "edge-send", "cli.js"), "update", "finish", mine.version ?? "", commit], { cwd: ROOT, stdio: "inherit" });
process.exit(finished.status ?? 1);

/** Where to download from: package.json → `edge-send.updateFrom`, or Edge Send's main branch. A `#` picks a branch, tag or commit. */
function updateSource(pkg: PackageJson): { url: string; ref: string; label: string } {
  const spec = (typeof pkg["edge-send"]?.updateFrom === "string" ? pkg["edge-send"].updateFrom.trim() : "") || DEFAULT_SOURCE;
  const hash = spec.lastIndexOf("#");
  const url = hash > 0 ? spec.slice(0, hash) : spec;
  const ref = hash > 0 ? spec.slice(hash + 1) : "HEAD";
  return { url, ref, label: `${url}#${ref}` };
}

/** Fetch one commit into a temporary folder, without touching the project's own git history. */
function download(source: { url: string; ref: string; label: string }): string {
  // A local path (a copy on disk) is read from the project, not from the temporary folder.
  const url = /^[a-z][a-z0-9+.-]*:\/\/|^[^/\\]+@[^/\\]+:/i.test(source.url) ? source.url : resolve(ROOT, source.url);
  const target = mkdtempSync(join(tmpdir(), "edge-send-update-"));
  for (const step of [["init", "-q"], ["fetch", "-q", "--depth", "1", "--no-tags", url, source.ref], ["checkout", "-q", "FETCH_HEAD"]]) {
    const result = run("git", step, target);
    if (result.code !== 0) {
      rmSync(target, { recursive: true, force: true });
      const reason = result.stderr.trim().split("\n").pop() ?? "";
      fail(`Could not download Edge Send from ${source.label}${reason ? `: ${reason}` : "."}`, "Check your connection (the address must be reachable from this machine) and run `npm run update` again.");
    }
  }
  for (const needed of ["edge-send/cli.js", "redoma/cli.js", LABEL]) {
    if (!existsSync(join(target, needed))) {
      rmSync(target, { recursive: true, force: true });
      fail(`${source.label} has no ${needed}: it is not an Edge Send repository (or not this layout).`, "Check `edge-send.updateFrom` in package.json, or remove it to update from Edge Send's repository.");
    }
  }
  return target;
}

/** The new package.json, with what belongs to this installation kept. */
function mergePackage(current: PackageJson, next: PackageJson): PackageJson {
  const result: PackageJson = { ...next, name: current.name };
  if (current.packageManager) result.packageManager = current.packageManager;
  const redoma = { ...next.redoma, ...current.redoma };
  for (const setting of RETIRED_SETTINGS) delete redoma[setting];
  result.redoma = redoma;
  const settings = { ...next["edge-send"], ...current["edge-send"] };
  if (Object.keys(settings).length > 0) result["edge-send"] = settings;
  return result;
}

/** Remove folders left empty by a delete, up to the project root. */
function pruneEmpty(folder: string): void {
  while (folder !== "." && folder !== "" && existsSync(join(ROOT, folder)) && readdirSync(join(ROOT, folder)).length === 0) {
    rmdirSync(join(ROOT, folder));
    folder = dirname(folder);
  }
}

/** Step two, run by the Edge Send that was just copied in. */
async function finish(previous: string, from: string): Promise<void> {
  requireProject();
  say("Installing the dependencies (npm install)...");
  const installed = run("npm", ["install", "--no-audit", "--no-fund"]);
  if (installed.code !== 0) {
    process.stderr.write(installed.stderr);
    fail("npm could not install the new version's dependencies (see above).", `Check your connection and run \`npm install\`, then \`npm run test\`. ${undoHint()}`);
  }
  await refreshRestrictLock();
  const version = readPackage().version ?? "unknown";
  say(`Edge Send ${previous && previous !== version ? `${previous} → ` : ""}${version}${from ? ` (${from.slice(0, 7)})` : ""}.`);
  say("Checking the app...");
  const tested = run(process.execPath, ["redoma/cli.js", "test"]);
  if (tested.code !== 0) {
    process.stderr.write(tested.stdout + tested.stderr);
    fail("The update is in place, but the app does not pass its checks (see above).", undoHint());
  }
  ok('Update complete and the app passes. Review with `git status`, then commit: git add -A && git commit -m "Update Edge Send"');
}
