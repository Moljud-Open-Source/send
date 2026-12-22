import type { Server } from "../deps/server.ts";
import { clearCookie, REFUSALS, SESSION_COOKIE, sessionToken } from "./auth.ts";
import { ChancelaError, chancelaUrl, configProblems, PROPS, resolveSession, type Refusal, type Session } from "./chancela.ts";
import type { Ctx } from "./http.ts";
import { cookie, escape, ownOrigin, page, redirect } from "./http.ts";
import { randomToken, safeEqual } from "./ids.ts";
import { LABEL } from "./label.ts";

// Pages are answered by routes, not served from public/, because only a route can send
// the security headers. They hold no inline script: scripts and styles are files in
// public/assets/.
//
// There is no sign-in page here. `/` asks Chancela who the browser is and either shows
// the panel or sends the person to sign in there (see docs/signin.md in Chancela).

const BRAND = `<img class="logo logo-light" src="${escape(LABEL.logo)}" alt="${escape(LABEL.name)}"><img class="logo logo-dark" src="${escape(LABEL.logoDark)}" alt="${escape(LABEL.name)}"><span class="prod">${escape(LABEL.product)}</span>`;

function document(title: string, script: string | null, body: string): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex">
<title>${escape(title)}</title>
<link rel="icon" href="${escape(LABEL.favicon)}">
<link rel="stylesheet" href="/assets/app.css">
<link rel="stylesheet" href="/label/theme.css">
${script ? `<script type="module" src="/assets/${script}"></script>` : ""}
</head>
${body}
</html>`;
}

/** A centered card with the logo and a message: no script, no data from the database. `html` is trusted markup. */
function notice(title: string, html: string, status = 200, wide = false): Response {
  return page(document(`${title} · ${LABEL.name}`, null, `<body class="center">
<main class="sheet${wide ? " guide" : ""}">
  <div class="brand">${BRAND}</div>
  <h1>${escape(title)}</h1>
  ${html}
</main>
</body>`), status);
}

/**
 * What whoever installs this app must do in Chancela and in Cloudflare. Shown while a
 * secret is missing or Chancela refuses this app. It names settings, never their values.
 */
function setupGuide(ctx: Ctx, origin: string, refusal: Refusal | null): Response {
  const missing = configProblems(ctx);
  // What to do about each refusal. The sentence before it (REFUSALS) says what was refused.
  const fix: Record<Refusal, string> = {
    CREDENTIAL: `No Chancela, abra o app, gere uma credencial nova e salve-a em <code>CHANCELA_API_KEY</code> (passos 1 e 2). Confira também se <code>CHANCELA_URL</code> aponta para o Chancela certo.`,
    SITE: `O endereço recusado foi <code>${escape(origin)}</code>. No Chancela, abra o app e escreva esse endereço em <b>Sites deste app</b> (passo 1). Se esse não é o endereço que as pessoas abrem no navegador, cadastre o endereço certo em <code>PUBLIC_ORIGIN</code> (passo 2).`,
    NO_SITE: `No Chancela, abra o app e escreva <code>${escape(origin)}</code> em <b>Sites deste app</b> (passo 1). O resto da configuração está certo.`,
  };
  const why = missing.length > 0
    ? `<p class="note">Falta configurar: ${missing.map((name) => `<code>${escape(name)}</code>`).join(" e ")}.</p>`
    : refusal
      ? `<p class="note"><b>Motivo:</b> ${escape(REFUSALS[refusal])}</p>\n<p class="note">${fix[refusal]}</p>`
      : "";
  return notice(`Configurar o ${LABEL.product}`, `${why}
<p class="note">Os usuários deste sistema vêm do Chancela. Quem administra o Chancela faz os passos 1 e 3; quem publica este sistema faz o passo 2.</p>
<ol class="steps">
<li><b>No Chancela, em Apps → Criar app</b>, dê o nome “${escape(LABEL.product)}” e copie a credencial <code>chk_…</code>, que aparece uma única vez. Depois, no app:
  <ul>
  <li>em Sites deste app, escreva <code>${escape(origin)}</code>;</li>
  <li>marque <b>Permitir tokens de API pessoais</b>: é com eles que os serviços chamam a API.</li>
  </ul></li>
<li><b>No painel da Cloudflare deste sistema</b> (Workers &amp; Pages → o Worker → Settings → Variables and Secrets → Add, tipo Secret), crie:
  <ul>
  <li><code>CHANCELA_URL</code>: o endereço do Chancela, como <code>https://chancela.suaempresa.com</code>;</li>
  <li><code>CHANCELA_API_KEY</code>: a credencial <code>chk_…</code> do passo 1;</li>
  <li><code>PUBLIC_ORIGIN</code> (opcional): o endereço que as pessoas abrem no navegador, como <code>https://send.suaempresa.com</code>, só o site, sem nada depois. É preciso apenas quando esse endereço só encaminha para o Worker e o endereço mostrado no passo 1 sai diferente (por exemplo, <code>…workers.dev</code>).</li>
  </ul></li>
<li><b>De volta ao Chancela, em Usuários</b>, abra cada pessoa. Administradores e o root do Chancela fazem tudo aqui. Para os demais, as permissões deste app aparecem assim que esta página carregar com os secrets configurados (o sistema envia o próprio schema ao Chancela): <code>readAll</code> vê tudo; <code>writeAll</code> também cadastra, edita, pausa e exclui disparos e credenciais. Sem uma delas, a pessoa não entra.</li>
</ol>
<p class="note">Depois de salvar, recarregue esta página.</p>
<p><a class="btn primary" href="/">Tentar de novo</a></p>`, 503, true);
}

const PANEL = document(LABEL.name, "app.js", `<body>
<header class="top">
  <a class="brand" href="#/">${BRAND}</a>
  <div class="top-right">
    <span id="status" class="status" data-s="loading" aria-live="polite"><i class="dot"></i><span id="status-text">Conectando…</span></span>
    <span class="who" id="me"></span>
    <button class="icon-btn" id="theme" type="button" aria-label="Alternar tema claro/escuro" title="Tema"></button>
    <button class="btn ghost sm" id="logout" type="button">Sair</button>
  </div>
</header>
<div class="banner" id="banner" hidden></div>
<main id="view" class="view"></main>
<div id="modals"></div>
<div class="toast" id="toast" role="status" aria-live="polite" hidden></div>
<noscript><p class="muted">Esta página precisa de JavaScript.</p></noscript>
</body>`);

const STATE_COOKIE = "es_login";
const STATE_PARAM = "s";

export function pageRoutes(server: Server, ctx: Ctx): void {
  // The whole sign-in. The browser arrives with this app's cookie, with a one-time code
  // from Chancela, or with nothing; Chancela says who it is or where to send it.
  server.route("GET", "/", async (request) => {
    const url = new URL(request.url);
    // The address in the person's browser, which is what Chancela must know and send them back to.
    const origin = ownOrigin(request, ctx.secrets);
    const secure = origin.startsWith("https:");

    // A code is accepted only in the browser that asked for it: the value in the address
    // must match the cookie set before leaving. Otherwise someone could hand a victim a
    // link that signs them in to the attacker's account.
    const code = url.searchParams.get("chancela_code");
    const state = cookie(request, STATE_COOKIE);
    const ours = code !== null && state !== null && state.length >= 20 && safeEqual(state, url.searchParams.get(STATE_PARAM) ?? "");

    let session: Session | null = null;
    let newState = "";
    try {
      if (ours) {
        const traded = await resolveSession(ctx, code, `${origin}/`);
        if (traded.who && traded.setCookie?.startsWith(`${SESSION_COOKIE}=`)) {
          return redirect("/", [traded.setCookie, clearCookie(STATE_COOKIE, request, ctx)]);
        }
      }
      const token = ours ? null : sessionToken(request);
      if (token) session = await resolveSession(ctx, token, `${origin}/`);
      // Nothing that opens a session: ask for the way to sign in, carrying a new state.
      if (!session?.who) {
        newState = randomToken();
        session = await resolveSession(ctx, null, `${origin}/?${STATE_PARAM}=${newState}`);
      }
    } catch (error) {
      if (!(error instanceof ChancelaError)) throw error;
      if (error.trouble !== "UNAVAILABLE") return setupGuide(ctx, origin, error.refusal);
      return notice("Chancela fora do ar", `<p class="note">O login deste sistema é feito pelo Chancela, que não respondeu agora. Tente de novo em instantes.</p>
<p><a class="btn primary" href="/">Tentar de novo</a></p>`, 503);
    }

    if (!session.who) {
      if (!session.next) return setupGuide(ctx, origin, "NO_SITE"); // no site registered for this app in Chancela
      return redirect(session.next, [`${STATE_COOKIE}=${newState}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`]);
    }
    if (url.search) return redirect("/");
    if (!session.who.can) {
      return notice("Sem acesso", `<p class="note">Você entrou como <b>${escape(session.who.email)}</b>, mas esse usuário não tem acesso ao ${escape(LABEL.product)}.</p>
<p class="note"><b>Motivo:</b> o seu usuário não é administrador nem root do Chancela e não tem nenhuma permissão deste sistema marcada: <code>${PROPS.read}</code> ou <code>${PROPS.write}</code>.</p>
<p class="note">Peça a um administrador do Chancela para abrir o seu usuário e, no app deste sistema, marcar <code>${PROPS.read}</code> (ver) ou <code>${PROPS.write}</code> (ver e alterar).</p>
<p><a class="btn primary" href="/">Tentar de novo</a> <a class="btn" href="${escape(chancelaUrl(ctx) ?? "/")}/me">Abrir o Chancela</a></p>`, 403);
    }
    return page(PANEL);
  });

  // After "Sair". Going straight back to `/` would sign the person in again, because the
  // session at Chancela is still open: only Chancela can end it.
  server.route("GET", "/saiu", () => {
    const chancela = chancelaUrl(ctx);
    return notice("Você saiu", `<p class="note">Você saiu do ${escape(LABEL.product)} neste navegador.</p>
<p class="note">Sua sessão no Chancela continua aberta, e é ela que abre este e os outros sistemas. Em um computador compartilhado, saia também de lá.</p>
<p><a class="btn primary" href="/">Entrar de novo</a>${chancela ? ` <a class="btn" href="${escape(chancela)}/me">Sair do Chancela</a>` : ""}</p>`);
  });
}
