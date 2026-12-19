// Worker entry point. Wrangler bundles this file; it wires the sandbox app to
// the platform. Nothing here is specific to one app.
//
// "redoma:app" is the project's sandbox/main.ts: the generated wrangler.jsonc
// maps the name to that file (`alias`), wherever this package is installed.
import main from "redoma:app";
import { createEngine } from "./app.ts";
import type { Env } from "./env.ts";

export { Database } from "./databases.ts";

const engine = createEngine(main);

export default {
  fetch: (request, env) => engine.fetch(request, env),
  scheduled: (controller, env, ctx) => {
    const run = engine.scheduled(controller, env);
    ctx.waitUntil(run);
    return run;
  },
} satisfies ExportedHandler<Env>;
