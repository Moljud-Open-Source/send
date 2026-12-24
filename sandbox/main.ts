import type { Deps } from "../deps/index.ts";
import { authRoutes } from "./auth.ts";
import { credentialRoutes, openCredentials } from "./credentials.ts";
import type { Ctx } from "./http.ts";
import { fail } from "./http.ts";
import { pageRoutes } from "./pages.ts";
import { sendRoutes } from "./routes.ts";
import { wake } from "./runner.ts";
import { openIndex } from "./store.ts";

/**
 * Edge Send: scheduled HTTPS requests.
 *
 * A send is a request (address, headers, body) registered to be made at a
 * time, tried again when it fails, and repeated if it recurs: every 2 hours,
 * every day, every week. It may hold several requests, each to its own address,
 * all made at the same time in each run. It may have a condition: another request, asked
 * first, with the answer expected of it (status, headers, body), which says whether the send goes out. How to set it up is in README.md; the API
 * is in docs/api.md.
 *
 * It keeps no users of its own. People and services are known to Chancela,
 * which says what they may do here: its administrators and its root do everything;
 * for the others, the props `readAll` and `writeAll`.
 *
 *   validate.ts   the contract: what a send may be
 *   store.ts      where a send lives: its own database, and the index for the list
 *   runner.ts     what happens when a send's alarm rings: check its condition, deliver, retry, repeat
 *   routes.ts     the API (`/sends…`)
 *   credentials.ts  named secrets a send uses as `{{NAME}}`, and their API
 *   chancela.ts   the only file that talks to Chancela
 *   auth.ts       who is making a request (API token or the panel's cookie)
 *   pages.ts      HTML with security headers; `/` is also the sign-in
 */
export default function main({ server, databases, secrets, http, alarms }: Deps) {
  // Each send has one alarm, named by its id: the next thing it has to do.
  const alarm = alarms.handle("send", (id, time) => wake(ctx, id, time));
  const ctx: Ctx = { index: openIndex(databases), credentials: openCredentials(databases), databases, secrets, http, alarm };

  authRoutes(server, ctx);
  sendRoutes(server, ctx);
  credentialRoutes(server, ctx);
  pageRoutes(server, ctx);
  for (const path of ["/sends/*", "/credentials/*"]) server.route("*", path, () => fail(404, "not_found", "Rota não encontrada."));
}
