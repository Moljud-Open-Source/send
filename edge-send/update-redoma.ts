// npm run update-redoma
// Bring the Redoma engine (redoma/ and deps/) up to date with Redoma's own
// repository (or package.json → `redoma.updateFrom`). This is Redoma's update,
// unchanged: it asks first and checks the app afterwards. Then it puts
// Edge Send's scripts back in package.json, because Redoma's update rewrites
// the scripts it knows, `update` included, to its own.
//
// `npm run update` brings the Redoma version Edge Send was tested with; this
// one goes straight to the newest Redoma. It is mainly for whoever maintains
// Edge Send itself.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { ROOT, refreshRestrictLock, requireProject, restoreScripts, say } from "./tools.ts";

requireProject();
const updated = spawnSync(process.execPath, [join(ROOT, "redoma", "cli.js"), "update", ...process.argv.slice(2)], { cwd: ROOT, stdio: "inherit" });
if (restoreScripts()) {
  await refreshRestrictLock();
  say("Edge Send's `update` and `update-redoma` scripts were put back in package.json.");
}
process.exit(updated.status ?? 1);
