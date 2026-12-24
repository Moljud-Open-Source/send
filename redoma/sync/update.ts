// The one function behind every script in sync/.
//
// A script in sync/ (sync/redoma.ts, sync/<product>.ts) is a short list of
// what one update brings from one source. It calls `update()` with that list,
// and nothing outside the list is written, except what step two does, which
// is the same for every script and is listed in finish.ts.
//
// Step one runs here, in the engine the project has today: refuse to run over
// uncommitted work, download one commit of the source, show every file that
// changes, ask, write. Inside a GitHub Actions run (action.ts) the script gets
// --ci and does not ask: the request that started the run is the confirmation. Step two (finish.ts) runs from the copy that was just
// written, so a new version decides how its own update ends.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { CLI, ROOT, fail, run, say } from "../tools/cli.ts";
import { confirmByTyping, requireTerminal } from "../tools/prompt.ts";

/** What a script in sync/ declares. Paths are relative to the project and name a file or a whole folder. */
export interface Sync {
  /** What is being updated, as the messages and the commit name it. */
  name: string;
  /** Where from: a git repository and, after `#`, a branch, tag or commit. `#latest-tag` is the highest vX.Y.Z tag. */
  source: string;
  /** The file that holds the version: a JSON file with a `version`, or a text file with only the version. */
  version?: string;
  /** Become exactly the source's: files are written over, and files the source no longer has are deleted. */
  replace: string[];
  /** Only files that are missing here are created. Nothing is overwritten or deleted. */
  addOnly?: string[];
  /** JSON files that stay yours, except these fields, which come from the source. */
  takeFields?: Record<string, string[]>;
  /** JSON files that come from the source, except these fields, which stay yours. */
  keepFields?: Record<string, string[]>;
  /** Never touched, even inside a `replace` folder. sync/ is always in this list. */
  never?: string[];
  /** Commands run after the files are written, before `npm install`. They get SYNC_PREVIOUS_VERSION. */
  after?: string[];
}

export interface Plan {
  writes: Map<string, Buffer>;
  deletes: string[];
  /** "A path", "M path", "D path": every file the update changes. */
  lines: string[];
  /** The diff between this script and the source's copy of it, when they differ. */
  scriptDiff: string;
}

/** What step two needs to know. It travels as one JSON argument. */
export interface Job {
  name: string;
  previous: string;
  version?: string;
  commit: string;
  after: string[];
  commitWhenDone: boolean;
}

const SYNC_FOLDER = "sync";
const under = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);
const clean = (path: string): string => path.split("\\").join("/").replace(/^\.?\/+|\/+$/g, "");
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** One field of a JSON file, where `winner` is the side the field belongs to. Objects and lists keep what only the other side has. */
function mergeField(winner: unknown, other: unknown): unknown {
  if (isObject(winner) && isObject(other)) return { ...other, ...winner };
  if (Array.isArray(winner) && Array.isArray(other)) return [...other, ...winner.filter((item) => !other.includes(item))];
  return winner;
}

function readVersion(root: string, file: string | undefined): string {
  if (!file || !existsSync(join(root, file))) return "";
  const text = readFileSync(join(root, file), "utf8");
  if (!file.endsWith(".json")) return text.trim();
  try {
    return String((JSON.parse(text) as { version?: unknown }).version ?? "");
  } catch {
    return "";
  }
}

/** The highest vX.Y.Z tag of a repository, or undefined when it has none. */
function latestTag(url: string): string | undefined {
  const listed = run("git", ["ls-remote", "--tags", "--refs", url]);
  if (listed.code !== 0) return undefined;
  const tags = listed.stdout.split("\n").map((line) => /refs\/tags\/(v\d+\.\d+\.\d+)$/.exec(line.trim())?.[1]).filter((tag): tag is string => Boolean(tag));
  const parts = (tag: string): number[] => tag.slice(1).split(".").map(Number);
  return tags.sort((a, b) => parts(a).map((part, index) => part - parts(b)[index]!).find((difference) => difference !== 0) ?? 0).at(-1);
}

export interface Download {
  /** A temporary folder holding the source. Delete it when done. */
  folder: string;
  commit: string;
  /** The address and the branch, tag or commit that was fetched. */
  label: string;
}

/** Fetch one commit of the source into a temporary folder, without touching the project's own git history. */
export function download(sync: Sync): Download {
  const hash = sync.source.lastIndexOf("#");
  const address = (hash > 0 ? sync.source.slice(0, hash) : sync.source).trim();
  // A local path (a copy on disk) is read from the project root, not from the temporary folder.
  const url = /^[a-z][a-z0-9+.-]*:\/\/|^[^/\\]+@[^/\\]+:/i.test(address) ? address : resolve(ROOT, address);
  let ref = hash > 0 ? sync.source.slice(hash + 1).trim() : "HEAD";
  if (ref === "latest-tag") ref = latestTag(url) ?? "HEAD";
  const label = `${address}#${ref}`;
  const folder = mkdtempSync(join(tmpdir(), "redoma-sync-"));
  const giveUp = (what: string, next: string): never => {
    rmSync(folder, { recursive: true, force: true });
    fail(what, next);
  };
  for (const step of [["init", "-q"], ["fetch", "-q", "--depth", "1", "--no-tags", url, ref], ["checkout", "-q", "FETCH_HEAD"]]) {
    const result = run("git", step, { cwd: folder });
    if (result.code !== 0) {
      const reason = result.stderr.trim().split("\n").pop() ?? "";
      giveUp(`Could not download ${sync.name} from ${label}${reason ? `: ${reason}` : "."}`, "Check your connection and the address in sync/sources.ts, then run the command again.");
    }
  }
  if (!sync.replace.some((path) => existsSync(join(folder, clean(path))))) {
    giveUp(`${label} has none of ${sync.replace.join(", ")}: it is not a ${sync.name} repository.`, "Check the address in sync/sources.ts.");
  }
  return { folder, commit: run("git", ["rev-parse", "HEAD"], { cwd: folder }).stdout.trim(), label };
}

/** Work out every write and delete, without touching anything. `script` is the sync/ script that is running. */
export function plan(sync: Sync, folder: string, script = ""): Plan {
  const replace = sync.replace.map(clean);
  const addOnly = (sync.addOnly ?? []).map(clean);
  const never = [SYNC_FOLDER, ...(sync.never ?? []).map(clean)];
  const fields = new Map<string, { names: string[]; fromSource: boolean }>();
  for (const [file, names] of Object.entries(sync.takeFields ?? {})) fields.set(clean(file), { names, fromSource: true });
  for (const [file, names] of Object.entries(sync.keepFields ?? {})) fields.set(clean(file), { names, fromSource: false });

  const local = (path: string): Buffer | undefined => (existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path)) : undefined);
  const tracked = (cwd: string, paths: string[] = []): string[] => run("git", ["ls-files", "-z", "--", ...paths], { cwd }).stdout.split("\0").filter(Boolean);
  const incoming = new Set(tracked(folder));
  const writes = new Map<string, Buffer>();
  const skipped = (path: string): boolean => never.some((folder) => under(path, folder));

  for (const path of [...incoming].sort()) {
    if (skipped(path) || fields.has(path)) continue;
    const content = readFileSync(join(folder, path));
    const current = local(path);
    if (addOnly.some((folder) => under(path, folder))) {
      if (!current) writes.set(path, content);
    } else if (replace.some((folder) => under(path, folder)) && !current?.equals(content)) {
      writes.set(path, content);
    }
  }

  for (const [file, { names, fromSource }] of fields) {
    if (skipped(file) || !incoming.has(file)) continue;
    const current = local(file);
    const theirs = JSON.parse(readFileSync(join(folder, file), "utf8")) as Record<string, unknown>;
    const mine = current ? (JSON.parse(current.toString("utf8")) as Record<string, unknown>) : undefined;
    // The file belongs to one side and the named fields to the other.
    const [owner, other] = fromSource ? [mine ?? theirs, theirs] : [theirs, mine ?? theirs];
    const result = { ...owner };
    for (const name of names) if (name in other) result[name] = mergeField(other[name], owner[name]);
    const text = Buffer.from(`${JSON.stringify(result, null, 2)}\n`);
    if (!current?.equals(text)) writes.set(file, text);
  }

  // npm writes the project's name in the lock: a lock that comes from the source gets this project's.
  const lock = writes.get("package-lock.json");
  const pkg = writes.get("package.json") ?? local("package.json");
  if (lock && pkg) {
    const name = (JSON.parse(pkg.toString("utf8")) as { name?: string }).name;
    const parsed = JSON.parse(lock.toString("utf8")) as { name?: string; packages?: Record<string, { name?: string }> };
    if (name && parsed.name !== name) {
      parsed.name = name;
      if (parsed.packages?.[""]) parsed.packages[""].name = name;
      const text = Buffer.from(`${JSON.stringify(parsed, null, 2)}\n`);
      if (local("package-lock.json")?.equals(text)) writes.delete("package-lock.json");
      else writes.set("package-lock.json", text);
    }
  }

  const deletes = tracked(ROOT, replace).filter((path) => !incoming.has(path) && !skipped(path) && !fields.has(path) && !addOnly.some((folder) => under(path, folder)));
  const lines = [...[...writes.keys()].map((path) => `${local(path) ? "M" : "A"} ${path}`), ...deletes.map((path) => `D ${path}`)].sort((a, b) => a.slice(2).localeCompare(b.slice(2)));

  let scriptDiff = "";
  if (script && incoming.has(script) && !local(script)?.equals(readFileSync(join(folder, script)))) {
    scriptDiff = run("git", ["diff", "--no-index", "--no-color", "--", join(ROOT, script), join(folder, script)]).stdout.split("\n").slice(4).join("\n").trim();
  }
  return { writes, deletes, lines, scriptDiff };
}

/** Write and delete what the plan says, and remove the folders a delete left empty. */
export function apply(planned: Plan): void {
  for (const [path, content] of planned.writes) {
    mkdirSync(dirname(join(ROOT, path)), { recursive: true });
    writeFileSync(join(ROOT, path), content);
  }
  for (const path of planned.deletes) {
    rmSync(join(ROOT, path), { force: true });
    for (let folder = dirname(path); folder !== "." && existsSync(join(ROOT, folder)) && readdirSync(join(ROOT, folder)).length === 0; folder = dirname(folder)) {
      rmdirSync(join(ROOT, folder));
    }
  }
}

/** Run one update: what a script in sync/ calls. */
export async function update(sync: Sync): Promise<void> {
  const script = clean(relative(ROOT, process.argv[1] ?? ""));
  const how = `node ${script || "sync/<script>.ts"}`;
  const flags = process.argv.slice(2);
  const unknown = flags.find((flag) => flag !== "--commit" && flag !== "--ci");
  if (unknown) fail(`Unknown option "${unknown}".`, `Run \`${how}\`, or \`${how} --commit\` to also commit the update when the app passes.`);
  // In a GitHub Actions run nobody is there to confirm: whoever started the run already did.
  const unattended = flags.includes("--ci");
  if (unattended && process.env.GITHUB_ACTIONS !== "true") {
    fail("--ci only works inside a GitHub Actions run (.github/workflows/sync.yml).", `On your computer, run \`${how}\` and confirm the update yourself.`);
  }

  const status = run("git", ["status", "--porcelain"]);
  if (status.code !== 0) fail("An update needs this folder to be a git repository: git is what lets you review and undo the update.", "Run `git init`, commit your work, then try again.");
  const dirty = status.stdout.split("\n").filter((line) => line.trim() !== "").map((line) => line.slice(3));
  if (dirty.length > 0) {
    process.stderr.write("✗ Not updating: these files have changes that are not committed.\n");
    for (const file of dirty) process.stderr.write(`  ${file}\n`);
    process.stderr.write(`→ Commit them (or discard them), then run \`${how}\` again.\n`);
    process.exit(1);
  }
  if (!unattended) requireTerminal(`Updating ${sync.name}`, "it overwrites files of the project, so a person has to confirm it.");

  say(`Downloading ${sync.name}...`);
  const fetched = download(sync);
  const cleanUp = (): void => rmSync(fetched.folder, { recursive: true, force: true });
  const planned = plan(sync, fetched.folder, script);
  const previous = readVersion(ROOT, sync.version);
  const next = readVersion(fetched.folder, sync.version);

  if (planned.lines.length === 0) {
    cleanUp();
    say(`Already up to date: ${sync.name} ${previous} (${fetched.commit.slice(0, 7)}) is what ${fetched.label} has.`);
    return;
  }

  say(`${sync.name} here: ${previous || "unknown"}. In ${fetched.label}: ${next || "unknown"} (${fetched.commit.slice(0, 7)}).`);
  say(`${planned.lines.length} file${planned.lines.length === 1 ? "" : "s"} change (M changed, A added, D deleted):`);
  for (const line of planned.lines) say(`  ${line}`);
  say("Then: " + [...(sync.after ?? []), "npm install", "your project's name is put back in package-lock.json and wrangler.jsonc", "the restrict lock is refreshed if it is on", "npm run test", ...(flags.includes("--commit") ? ["git commit"] : [])].join("; ") + ".");
  if (planned.scriptDiff) {
    say(`\n${script} is yours and is not updated. The source's copy differs from it (- yours, + the source's):\n${planned.scriptDiff}\n`);
  }
  if (!unattended && !(await confirmByTyping("Apply the update?", "update"))) {
    cleanUp();
    fail("Cancelled. Nothing was changed.");
  }

  apply(planned);
  cleanUp();
  // From here on the new files are in place: let the new version finish the job.
  const job: Job = { name: sync.name, previous, version: sync.version, commit: fetched.commit, after: sync.after ?? [], commitWhenDone: flags.includes("--commit") };
  const finish = join(ROOT, "redoma", "sync", "finish.ts");
  // A source older than sync/ has no finish.ts: its engine finishes the way it always did.
  const args = existsSync(finish) ? [finish, JSON.stringify(job)] : [CLI, "update", "finish", previous, fetched.commit];
  process.exit(spawnSync(process.execPath, args, { cwd: ROOT, stdio: "inherit" }).status ?? 1);
}
