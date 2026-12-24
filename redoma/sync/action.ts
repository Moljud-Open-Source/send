// What .github/workflows/sync.yml runs: the scripts of sync/, on GitHub,
// started by a web request instead of a person at a terminal.
//
//   SYNC_SCRIPT=""        every script except sync/redoma.ts: a copy of a
//                         product follows the product, which brings the engine
//                         it was tested with. A project with only
//                         sync/redoma.ts runs that one.
//   SYNC_SCRIPT="redoma"  only sync/redoma.ts (any script is named the same way)
//   SYNC_SCRIPT="all"     every script, sync/redoma.ts last
//
// Each script runs with --ci --commit: it does not ask, and it commits only
// when `npm run test` passes. The first one that fails stops the run, and
// nothing of it is pushed. Pushing is the workflow's job, not this file's.
import { spawnSync } from "node:child_process";
import { appendFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT, fail, ok, run, say } from "../tools/cli.ts";

if (process.env.GITHUB_ACTIONS !== "true") {
  fail("This is the entry point of .github/workflows/sync.yml: it only runs inside GitHub Actions.", "On your computer, run the script you want yourself, for example `node sync/redoma.ts`.");
}

const ENGINE_SCRIPT = "redoma";
const available = readdirSync(join(ROOT, "sync")).filter((file) => file.endsWith(".ts") && file !== "sources.ts").map((file) => file.slice(0, -3)).sort();
const products = available.filter((name) => name !== ENGINE_SCRIPT);
const asked = (process.env.SYNC_SCRIPT ?? "").trim().replace(/^sync\//, "").replace(/\.ts$/, "");

let scripts: string[];
if (asked === "") scripts = products.length > 0 ? products : available;
else if (asked === "all") scripts = [...products, ...available.filter((name) => name === ENGINE_SCRIPT)];
else if (available.includes(asked)) scripts = [asked];
else fail(`No update script named "${asked}" in sync/.`, `Send one of: ${[...available, "all"].join(", ")}. Or send none, to run ${products.length > 0 ? products.join(", ") : available.join(", ")}.`);
if (scripts.length === 0) fail("There is no update script in sync/.", "Bring sync/ from the template: https://github.com/Moljud-Open-Source/Redoma");

const head = (): string => run("git", ["rev-parse", "HEAD"]).stdout.trim();
const before = head();
for (const name of scripts) {
  say(`\n── sync/${name}.ts`);
  const ran = spawnSync(process.execPath, [join("sync", `${name}.ts`), "--ci", "--commit"], { cwd: ROOT, stdio: "inherit" });
  if (ran.status !== 0) fail(`sync/${name}.ts did not finish (see above). Nothing was pushed.`, "Fix what it reports, or run it on your computer to see the details.");
}

const commits = before === head() ? "" : run("git", ["log", "--format=- %s (%h)", `${before}..HEAD`]).stdout.trim();
// What the workflow reads to decide whether there is something to push.
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${commits ? "true" : "false"}\n`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, commits ? `### Updated\n\n${commits}\n` : `### Already up to date\n\nNothing to update in ${scripts.map((name) => `\`sync/${name}.ts\``).join(", ")}.\n`);
ok(commits ? `Updated:\n${commits}` : "Already up to date. Nothing to push.");
