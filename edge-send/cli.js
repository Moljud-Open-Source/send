#!/usr/bin/env node
// What is left of `npm run update`: updates are now the scripts in sync/
// (node sync/send.ts for Edge Send, node sync/redoma.ts for the engine).
//
// A copy that still has the old command runs it one last time. Its old code
// copies the new version in and calls `update finish`, which lands here: the
// settings the old command kept in package.json move to sync/, and Redoma
// finishes the update. The next version of Edge Send removes this folder.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

if (process.argv[2] !== "update" || process.argv[3] !== "finish") {
  process.stderr.write("✗ `npm run update` is now a script in sync/.\n→ Run `node sync/send.ts` to update Edge Send, or `node sync/redoma.ts` to update only the engine.\n");
  process.exit(1);
}

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const old = pkg["edge-send"] ?? {};
if (typeof old.updateFrom === "string" && old.updateFrom.trim() && existsSync("sync/sources.ts")) {
  const sources = readFileSync("sync/sources.ts", "utf8");
  writeFileSync("sync/sources.ts", sources.replace(/(export const SEND = )"[^"]*"/, `$1${JSON.stringify(old.updateFrom.trim())}`));
  process.stdout.write(`Your update address (${old.updateFrom.trim()}) moved to sync/sources.ts.\n`);
}
if (Array.isArray(old.keep) && old.keep.length > 0) {
  process.stdout.write(`! package.json → edge-send.keep is no longer read. Add these paths to \`never\` in sync/send.ts: ${old.keep.join(", ")}\n`);
}
if ("edge-send" in pkg) {
  delete pkg["edge-send"];
  writeFileSync("package.json", `${JSON.stringify(pkg, null, 2)}\n`);
}
process.stdout.write("`npm run update` is gone: from now on, update with `node sync/send.ts`.\n");

const job = { name: "Edge Send", previous: process.argv[4] ?? "", version: "package.json", commit: process.argv[5] ?? "", after: [], commitWhenDone: false };
process.exit(spawnSync(process.execPath, ["redoma/sync/finish.ts", JSON.stringify(job)], { stdio: "inherit" }).status ?? 1);
