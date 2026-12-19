import type { Server } from "../deps/server.ts";
import { clearCookie, REFUSALS, SESSION_COOKIE, sessionToken } from "./auth.ts";
import { ChancelaError, chancelaUrl, configProblems, FLAGS, resolveSession, type Refusal, type Session } from "./chancela.ts";
import type { Ctx } from "./http.ts";
import { cookie, escape, ownOrigin, page, redirect } from "./http.ts";
import { randomToken, safeEqual } from "./ids.ts";

// Pages are answered by routes, not served from public/, because only a route can send
// the security headers. They hold no inline script: scripts and styles are files in
// public/assets/.
//
// There is no sign-in page here. `/` asks Chancela who the browser is and either shows
// the panel or sends the person to sign in there (see docs/signin.md in Chancela).

const FONTS = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,500..800&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&family=Nunito:wght@800&display=swap">`;

const LOGO = `<svg class="logo" viewBox="0 0 132 34" role="img" aria-label="Moljud">
<circle cx="17" cy="17" r="13.5" fill="none" stroke="#FD7247" stroke-width="2.6"/>
<path d="M10 13.2h13.2M19.6 9.6l3.8 3.6-3.8 3.6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M24 20.8H10.8M14.4 17.2l-3.8 3.6 3.8 3.6" fill="none" stroke="#FD7247" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
<text x="38" y="25" fill="currentColor" font-family="Nunito,'Arial Rounded MT Bold',system-ui,sans-serif" font-weight="800" font-size="24" letter-spacing="-.2">moljud</text>
</svg>`;

const PRODUCT = "Edge Send";

function document(title: string, script: string | null, body: string, fonts: boolean): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex">
<title>${title}</title>
${fonts ? FONTS : ""}
<link rel="stylesheet" href="/assets/app.css">
${script ? `<script type="module" src="/assets/${script}"></script>` : ""}
</head>
${body}
</html>`;
}

/** A centered card with the logo and a message: no script, no data from the database. `html` is trusted markup. */
function notice(title: string, html: string, status = 200, wide = false): Response {
  return page(document(`${title} · Moljud ${PRODUCT}`, null, `<body class="center">
<main class="sheet${wide ? " guide" : ""}">
  <div class="brand">${LOGO}<span class="prod">${PRODUCT}</span></div>
  <h1>${escape(title)}</h1>
  ${html}
</main>
</body>`, false), false, status);
}

/**
 * What whoever installs this app must do in Chancela and in Cloudflare. Shown while a
 * secret is missing or Chancela refuses this app. It names settings, never their values.
 */
function setupGuide(ctx: Ctx, origin: string, refusal: Refusal | null): Response {
  const missing = configProblems(ctx);
  // What to do about each refusal. The sentence before it (REFUSALS) says what was refused.
  const fix: Record<Refusal, string> = {
    CREDENTIAL: `No Chancela, abra o app, gere uma credencial nova e salve-a em <code>CHANCELA_API_KEY</code> (passos 2 e 4). Confira também se <code>CHANCELA_URL</code> aponta para o Chancela certo.`,
    SITE: `O endereço recusado foi <code>${escape(origin)}</code>. No Chancela, abra o app e escreva esse endereço em <b>Sites deste app</b> (passo 2). Se esse não é o endereço que as pessoas abrem no navegador, cadastre o endereço certo em <code>PUBLIC_ORIGIN</code> (passo 4).`,
    NO_SITE: `No Chancela, abra o app e escreva <code>${escape(origin)}</code> em <b>Sites deste app</b> (passo 2). O resto da configuração está certo.`,
  };
  const why = missing.length > 0
    ? `<p class="note">Falta configurar: ${missing.map((name) => `<code>${escape(name)}</code>`).join(" e ")}.</p>`
    : refusal
      ? `<p class="note"><b>Motivo:</b> ${escape(REFUSALS[refusal])}</p>\n<p class="note">${fix[refusal]}</p>`
      : "";
  return notice("Configurar o Edge Send", `${why}
<p class="note">Os usuários deste sistema vêm do Chancela. Quem administra o Chancela faz os passos 1 a 3; quem publica este sistema faz o passo 4.</p>
<ol class="steps">
<li><b>No Chancela, em Schema → Import JSON</b>, importe o schema dos usuários internos da Moljud: ele traz a chave <code>role</code> (<code>administrador</code>, <code>funcionario</code> ou <code>visitante</code>) e as permissões deste sistema, <code>${FLAGS.readAll}</code> e <code>${FLAGS.editAll}</code>. (Só na primeira vez.)</li>
<li><b>Em Apps → Criar app</b>, dê o nome “Edge Send” e copie a credencial <code>chk_…</code>, que aparece uma única vez. Depois, no app:
  <ul>
  <li>marque <b>Ler</b> em <code>role</code>, <code>${FLAGS.readAll}</code> e <code>${FLAGS.editAll}</code>, e só nelas (não marque Escrever);</li>
  <li>em Sites deste app, escreva <code>${escape(origin)}</code>;</li>
  <li>marque <b>Permitir tokens de API pessoais</b>: é com eles que os serviços chamam a API.</li>
  </ul></li>
<li><b>Em Usuários</b>, defina o <code>role</code> de cada pessoa. <code>administrador</code> faz tudo. <code>funcionario</code> e <code>visitante</code> só fazem o que as permissões marcadas dão: <code>${FLAGS.readAll}</code> vê tudo; <code>${FLAGS.editAll}</code> também cadastra, edita, pausa e exclui disparos. Sem nenhuma delas, ou sem um <code>role</code> válido, a pessoa não entra.</li>
<li><b>No painel da Cloudflare deste sistema</b> (Workers &amp; Pages → o Worker → Settings → Variables and Secrets → Add, tipo Secret), crie:
  <ul>
  <li><code>CHANCELA_URL</code>: o endereço do Chancela, como <code>https://chancela.suaempresa.com</code>;</li>
  <li><code>CHANCELA_API_KEY</code>: a credencial <code>chk_…</code> do passo 2;</li>
  <li><code>PUBLIC_ORIGIN</code> (opcional): o endereço que as pessoas abrem no navegador, como <code>https://send.suaempresa.com</code>, só o site, sem nada depois. É preciso apenas quando esse endereço só encaminha para o Worker e o endereço mostrado no passo 2 sai diferente (por exemplo, <code>…workers.dev</code>).</li>
  </ul></li>
</ol>
<p class="note">Depois de salvar, recarregue esta página.</p>
<p><a class="btn primary" href="/">Tentar de novo</a></p>`, 503, true);
}

const PANEL = document("Moljud Edge Send", "app.js", `<body>
<header class="top">
  <a class="brand" href="#/">${LOGO}<span class="prod">${PRODUCT}</span></a>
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
</body>`, true);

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
    if (!session.who.role || !session.who.can) {
      const why = !session.who.role
        ? `<p class="note"><b>Motivo:</b> o Chancela não informou a este sistema um valor válido da prop <code>role</code> para o seu usuário. Os valores aceitos são <code>administrador</code>, <code>funcionario</code> e <code>visitante</code>.</p>
<p class="note">Peça a um administrador do Chancela para conferir duas coisas: que o seu usuário tem a prop <code>role</code> com um desses valores, e que o app deste sistema tem <b>Ler</b> marcado na prop <code>role</code> (sem isso o Chancela não a mostra a este sistema).</p>`
        : `<p class="note"><b>Motivo:</b> o seu usuário é <code>${escape(session.who.role)}</code> e não tem nenhuma permissão deste sistema: <code>${FLAGS.readAll}</code> ou <code>${FLAGS.editAll}</code>.</p>
<p class="note">Peça a um administrador do Chancela para marcar a permissão de que você precisa no seu usuário, e para conferir que o app deste sistema tem <b>Ler</b> marcado nessas permissões (sem isso o Chancela não as mostra a este sistema).</p>`;
      return notice("Sem acesso", `<p class="note">Você entrou como <b>${escape(session.who.email)}</b>, mas esse usuário não tem acesso ao Edge Send.</p>
${why}
<p><a class="btn primary" href="/">Tentar de novo</a> <a class="btn" href="${escape(chancelaUrl(ctx) ?? "/")}/me">Abrir o Chancela</a></p>`, 403);
    }
    return page(PANEL, true);
  });

  // After "Sair". Going straight back to `/` would sign the person in again, because the
  // session at Chancela is still open: only Chancela can end it.
  server.route("GET", "/saiu", () => {
    const chancela = chancelaUrl(ctx);
    return notice("Você saiu", `<p class="note">Você saiu do Edge Send neste navegador.</p>
<p class="note">Sua sessão no Chancela continua aberta, e é ela que abre este e os outros sistemas. Em um computador compartilhado, saia também de lá.</p>
<p><a class="btn primary" href="/">Entrar de novo</a>${chancela ? ` <a class="btn" href="${escape(chancela)}/me">Sair do Chancela</a>` : ""}</p>`);
  });
}
