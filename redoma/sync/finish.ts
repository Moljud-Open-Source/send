// Step two of every update, run from the files that were just written:
//
//   1. the script's `after` commands
//   2. npm install
//   3. the project's name, put back in package-lock.json and wrangler.jsonc
//   4. the restrict lock, refreshed when it is on
//   5. npm run test
//   6. with --commit, one commit holding the whole update
//
// These are the only writes an update makes that its script in sync/ does not list.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, fail, ok, refuseSudo, run, say } from "../tools/cli.ts";
import { isRestricted, projectName } from "../tools/project.ts";
import { applyName } from "../tools/rename.ts";
import { writeAgentRules, writeRecord } from "../tools/restrict.ts";
import type { Job } from "./update.ts";

const UNDO = "To undo the update: git checkout HEAD -- . && git clean -fdq && npm install";

function versionNow(file: string | undefined): string {
  if (!file || !existsSync(join(ROOT, file))) return "";
  const text = readFileSync(join(ROOT, file), "utf8");
  if (!file.endsWith(".json")) return text.trim();
  return String((JSON.parse(text) as { version?: unknown }).version ?? "");
}

export async function finish(job: Job): Promise<void> {
  refuseSudo();
  for (const command of job.after) {
    say(`Running ${command}...`);
    const ran = spawnSync(command, { cwd: ROOT, shell: true, stdio: "inherit", env: { ...process.env, SYNC_PREVIOUS_VERSION: job.previous } });
    if (ran.status !== 0) fail(`\`${command}\` failed (see above).`, UNDO);
  }

  say("Installing the dependencies (npm install)...");
  const installed = run("npm", ["install", "--no-audit", "--no-fund"]);
  if (installed.code !== 0) {
    process.stderr.write(installed.stderr);
    fail("npm could not install the new version's dependencies (see above).", `Check your connection and run \`npm install\`, then \`npm run test\`. ${UNDO}`);
  }
  await applyName(projectName());
  if (isRestricted()) {
    writeAgentRules();
    writeRecord();
  }

  const version = versionNow(job.version);
  const moved = job.previous && version && job.previous !== version ? `${job.previous} → ${version}` : version;
  const title = `${job.name}${moved ? ` ${moved}` : ""}${job.commit ? ` (${job.commit.slice(0, 7)})` : ""}`;
  say(`${title}. Checking your app (npm run test)...`);
  const tested = run("npm", ["run", "test"]);
  if (tested.code !== 0) {
    process.stderr.write(tested.stdout + tested.stderr);
    fail("The update is in place, but your app does not pass with it (see above).", `Fix what the checks report and run \`npm run test\`. ${UNDO}`);
  }

  if (!job.commitWhenDone) {
    ok(`Update complete and your app passes. Review with \`git status\`, then commit: git add -A && git commit -m "Update ${job.name}"`);
    return;
  }
  const committed = run("git", ["add", "-A"]).code === 0 ? run("git", ["commit", "-q", "-m", `Update ${title}`]) : { code: 1, stdout: "", stderr: "git add failed" };
  if (committed.code !== 0) {
    process.stderr.write(committed.stdout + committed.stderr);
    fail("The update is in place and your app passes, but git could not commit it (see above).", 'Commit it yourself: git add -A && git commit -m "Update"');
  }
  ok(`Update complete, your app passes, and it is committed as "Update ${title}". To undo it: git revert HEAD`);
}

if (import.meta.main) await finish(JSON.parse(process.argv[2] ?? "{}") as Job);
