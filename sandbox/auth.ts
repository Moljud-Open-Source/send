import type { Server } from "../deps/server.ts";
import { ChancelaError, configProblems, PROPS, resolveApiToken, resolveSession, type Can, type Identity, type Refusal, type Trouble } from "./chancela.ts";
import type { Ctx } from "./http.ts";
import { cookie, empty, fail, json, ownOrigin, sameOrigin } from "./http.ts";

// Who is making a request. Nothing is stored here: Chancela is asked on every
// request, so signing out there, being deactivated, losing a permission or
// revoking a token takes effect at once.
//
// Every route of the API takes one of two proofs, and both come from Chancela:
// - `Authorization: Bearer cht_…`: a personal API token made in Chancela. It is
//   how services call the API (a service is an account of its own there);
// - the cookie Chancela's sign-in gives this app: how the panel calls the same
//   routes from the browser.

/** The e-mail is the id of a person or service. `username` is the part before the @, used as the name on screen. */
export type User = { email: string; admin: boolean; username: string; can: Can };

/**
 * What a route asks of the caller:
 * - read: any access (`readAll` or more);
 * - edit: `writeAll`, or being an administrator or the root of Chancela.
 */
export type Need = "read" | "edit";

/** The cookie Chancela's sign-in gives this app. Its name and attributes come from Chancela. */
export const SESSION_COOKIE = "chancela_app_session";
const TOKEN = /^[A-Za-z0-9_-]{20,100}$/;
const API_TOKEN = /^cht_[A-Za-z0-9_-]{20,100}$/;

export function sessionToken(request: Request): string | null {
  const token = cookie(request, SESSION_COOKIE);
  return token && TOKEN.test(token) ? token : null;
}

export function clearCookie(name: string, request: Request, ctx: Ctx): string {
  return `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${ownOrigin(request, ctx.secrets).startsWith("https:") ? "; Secure" : ""}`;
}

const TROUBLES: Record<Trouble, [code: string, message: string]> = {
  NOT_CONFIGURED: ["chancela_not_configured", "O login ainda não foi configurado. Abra a página inicial para ver os passos."],
  REFUSED: ["chancela_refused", "O Chancela recusou este sistema. Abra a página inicial para ver o motivo."],
  UNAVAILABLE: ["chancela_unavailable", "Não foi possível falar com o Chancela agora. Tente de novo em instantes."],
};

/** Why Chancela said no, in one sentence. The front page says the same, with the steps to fix it. */
export const REFUSALS: Record<Refusal, string> = {
  CREDENTIAL: "O Chancela recusou a credencial deste sistema: o valor de CHANCELA_API_KEY não é de nenhum app cadastrado lá (foi digitado errado, trocado, ou o app foi excluído).",
  SITE: "O Chancela aceitou a credencial, mas recusou o endereço deste sistema: ele não está entre os Sites do app no Chancela.",
  NO_SITE: "O Chancela aceitou a credencial, mas o app não tem nenhum site cadastrado lá.",
};

function troubleResponse(error: unknown): Response {
  if (!(error instanceof ChancelaError)) throw error;
  const [code, message] = TROUBLES[error.trouble];
  return fail(503, code, error.refusal ? `${REFUSALS[error.refusal]} Abra a página inicial para ver os passos.` : message);
}

type Guarded = (request: Request, user: User, params: Record<string, string>) => Response | Promise<Response>;

/** Wraps a route so it runs only for a caller Chancela vouches for, with what `need` asks. */
export function guarded(ctx: Ctx, need: Need, handler: Guarded) {
  return async (request: Request, params: Record<string, string>): Promise<Response> => {
    if (configProblems(ctx).length > 0) return troubleResponse(new ChancelaError("NOT_CONFIGURED"));
    const header = request.headers.get("Authorization");
    let who: Identity | null;
    try {
      if (header !== null) {
        // A token is never taken over plain HTTP. A local address is the developer's own machine.
        const { hostname } = new URL(request.url);
        const local = hostname === "localhost" || hostname === "127.0.0.1";
        if (!ownOrigin(request, ctx.secrets).startsWith("https:") && !local) return fail(401, "unauthorized", "Tokens só são aceitos por HTTPS.");
        const token = /^Bearer /i.test(header) ? header.slice(7).trim() : "";
        if (!API_TOKEN.test(token)) return fail(401, "unauthorized", "Envie um token válido em 'Authorization: Bearer cht_…'. O token é criado no perfil do Chancela.");
        who = await resolveApiToken(ctx, token);
        if (!who) return fail(401, "unauthorized", "Token inválido, expirado ou revogado.");
      } else {
        // The cookie travels on its own, so a change must come from this app's own page.
        if (request.method !== "GET" && !sameOrigin(request, ctx.secrets)) return fail(403, "forbidden_origin", "Requisição de outra origem.");
        const token = sessionToken(request);
        who = token ? (await resolveSession(ctx, token)).who : null;
        if (!who) return fail(401, "unauthorized", "Envie 'Authorization: Bearer cht_…' ou entre pelo navegador.");
      }
    } catch (error) {
      return troubleResponse(error);
    }
    if (!who.can) {
      return fail(403, "no_access", `Sem acesso ao Edge Send: falta a permissão ${PROPS.read} (ver) ou ${PROPS.write} (ver e alterar). Quem a marca é um administrador do Chancela.`);
    }
    if (need === "edit" && !who.can.edit) return fail(403, "forbidden", `Este perfil só consulta: para cadastrar ou alterar falta a permissão ${PROPS.write}, que um administrador do Chancela marca.`);
    return handler(request, { email: who.email, admin: who.admin, username: who.email.split("@")[0], can: who.can }, params);
  };
}

export function authRoutes(server: Server, ctx: Ctx): void {
  // Who the caller is and what they may do. The panel draws itself from this.
  server.route("GET", "/me", guarded(ctx, "read", (_request, user) => json(user)));

  // Signs out of this app only: the session at Chancela goes on (see the /saiu page).
  server.route("POST", "/logout", (request) => {
    if (!sameOrigin(request, ctx.secrets)) return fail(403, "forbidden_origin", "Requisição de outra origem.");
    const response = empty();
    response.headers.append("Set-Cookie", clearCookie(SESSION_COOKIE, request, ctx));
    return response;
  });
}
