// npm run update
// Replace redoma/ (the engine) and deps/ (the contract) with the newest ones
// from the template's repository, or from the address in package.json →
// `redoma.updateFrom`. Never touches sandbox/. Refuses to run over uncommitted
// changes, shows what changes and asks first, and checks the app against the
// new engine afterwards.
//
// `update finish` is the second step: the first one starts it from the engine
// it just copied in. Run it by hand to move a project off the old layout
// (see redoma/README.md).
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { CLI, fail, preflight, refuseSudo, say } from "../tools/cli.ts";
import { ENGINE_FOLDER, engineVersion, updateSource } from "../tools/project.ts";
import { confirmByTyping, requireTerminal } from "../tools/prompt.ts";
import { download, finishUpdate, incoming, replaceFolders, uncommitted } from "../tools/update.ts";

if (process.argv[2] === "finish") {
  // No full preflight: in a project that is moving off the old layout, npm install has not run yet.
  refuseSudo();
  await finishUpdate(process.argv[3] ?? "", process.argv[4] ?? "");
  process.exit(0);
}

preflight();
const dirty = uncommitted();
if (dirty.length > 0) {
  process.stderr.write("✗ Not updating: these files have changes that are not committed, and the update would overwrite them:\n");
  for (const file of dirty.slice(0, 20)) process.stderr.write(`  ${file}\n`);
  if (dirty.length > 20) process.stderr.write(`  ...and ${dirty.length - 20} more\n`);
  process.stderr.write("→ Commit them (or discard them with `git checkout`), then run `npm run update` again.\n");
  process.exit(1);
}
requireTerminal("Updating Redoma", `it replaces ${ENGINE_FOLDER}/ and deps/, so a person has to confirm it.`);

const source = updateSource();
say(`Downloading Redoma from ${source.label}...`);
const fetched = download(source);
const cleanUp = (): void => rmSync(fetched.folder, { recursive: true, force: true });
const current = engineVersion();
const next = engineVersion(join(fetched.folder, ENGINE_FOLDER));
const changes = incoming(fetched.folder);

if (changes.length === 0) {
  cleanUp();
  say(`Already up to date: Redoma ${current} (${fetched.commit.slice(0, 7)}) is the newest on ${source.label}.`);
  process.exit(0);
}

say(`Redoma here: ${current}. Newest: ${next} (${fetched.commit.slice(0, 7)}).`);
say(`The update replaces ${ENGINE_FOLDER}/ and deps/ with the new ones. ${changes.length} file${changes.length === 1 ? "" : "s"} change:`);
for (const line of changes.slice(0, 15)) say(`  ${line}`);
if (changes.length > 15) say(`  ...and ${changes.length - 15} more`);
say(`Anything changed by hand inside ${ENGINE_FOLDER}/ or deps/ is overwritten. sandbox/ and your README.md, AGENTS.md and CLAUDE.md are not touched.`);
if (!(await confirmByTyping("Apply the update?", "update"))) {
  cleanUp();
  fail("Cancelled. Nothing was changed.");
}

replaceFolders(fetched.folder);
cleanUp();
// From here on the new engine is in place: let it finish the job.
const finished = spawnSync(process.execPath, [CLI, "update", "finish", current, fetched.commit], { stdio: "inherit" });
process.exit(finished.status ?? 1);
