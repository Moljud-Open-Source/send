import { $, h, api, fill, icon, problem, toast } from "./ui.js";

// The panel: the list of sends, the form to register or edit one, and the page of one
// send with its history. It calls the same API the services call (/sends…), with the
// cookie from the sign-in. Whatever comes from the server goes on the page as text.
// What a person may do is decided by the server: here it only hides buttons.

const STATES = { agendado: ["Agendado", ""], executando: ["Executando", "warn"], concluido: ["Concluído", "ok"], falho: ["Falhou", "bad"], pausado: ["Pausado", "warn"] };
const UNITS = { minutes: ["minuto", "minutos"], hours: ["hora", "horas"], days: ["dia", "dias"], weeks: ["semana", "semanas"] };
const MASK = "********"; // what the API shows instead of a header's value; sent back, it keeps the value
// A rule of a condition reads as a sentence: what of the answer, how it compares, with which value.
/** What a rule can look at. A field and a header also take a name: "body.data.status", "header.etag". */
const WHATS = { status: "O status", body: "O corpo inteiro", field: "Um campo do JSON", header: "Um header", answer: "A resposta" };
const IS = {
  equal: "é igual a", not_equal: "é diferente de", contains: "contém", not_contains: "não contém", starts_with: "começa com", ends_with: "termina com",
  above: "é maior que", at_least: "é maior ou igual a", below: "é menor que", at_most: "é menor ou igual a",
  present: "existe", absent: "não existe", changed: "mudou desde a última vez",
};
/** These compare with nothing: the rule has no value. */
const ALONE = ["present", "absent", "changed"];
/** The comparisons each kind takes, and the ones that read differently for it. */
const isFor = (kind) => {
  if (kind === "answer") return { present: "veio", absent: "não veio (erro de rede ou tempo esgotado)" };
  if (kind === "status") return Object.fromEntries(Object.entries(IS).filter(([is]) => is !== "present" && is !== "absent"));
  return kind === "body" ? { ...IS, present: "não está vazio", absent: "está vazio" } : IS;
};
/** `what` as the form shows it: the kind, and the name of the field or of the header. */
const split = (what = "status") => (what.startsWith("body.") ? ["field", what.slice(5)] : what.startsWith("header.") ? ["header", what.slice(7)] : [what, ""]);
const MATCH = { all: "Todas as regras forem atendidas", any: "Qualquer uma das regras for atendida" };
const MAX_RULES = 10;
const PAGE = 50;

let me = null;
let modal = null;
let asked = 0; // the newest page load: an answer to an older one is dropped
/** The list on screen. `trail` holds what opens each page visited so far (null opens the first); its last entry is the page shown. */
const L = { q: "", status: "", recurring: "", trail: [null] };

// ---- Small pieces ----

const canEdit = () => me.can.edit;
const pill = (text, kind = "") => h("span", { class: `pill ${kind}`.trim() }, text);
const code = (text) => h("code", null, text);
const statePill = (status) => pill(...(STATES[status] ?? [status, ""]));
const path = (id, rest = "") => `/sends/${encodeURIComponent(id)}${rest}`;

/** Unix seconds as a date and time in this browser's time zone. */
function when(seconds) {
  if (seconds === null || seconds === undefined) return "–";
  return new Date(seconds * 1000).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function every(recurrence) {
  if (!recurrence) return "Único";
  const [one, many] = UNITS[recurrence.unit] ?? [recurrence.unit, recurrence.unit];
  return recurrence.every === 1 ? `A cada ${one}` : `A cada ${recurrence.every} ${many}`;
}

/** One rule, as a sentence. */
function ruleWords(rule) {
  const [kind, name] = split(rule.what);
  const subject = kind === "field" ? ["o campo ", code(name)] : kind === "header" ? ["o header ", code(name)] : { status: "o status", body: "o corpo", answer: "a resposta" }[kind] ?? rule.what;
  return [subject, " ", isFor(kind)[rule.is] ?? rule.is, rule.value !== null && [" ", code(rule.value)]];
}

/** The rules of a condition, in words: one, or several and how many of them must be met. */
function rule(condition) {
  if (condition.rules.length === 1) return ["Dispara quando ", ruleWords(condition.rules[0])];
  return [
    condition.match === "any" ? "Dispara quando qualquer uma das regras é atendida:" : "Dispara quando todas as regras são atendidas:",
    h("ul", { class: "rules" }, condition.rules.map((one) => h("li", null, ruleWords(one)))),
  ];
}

function statusCode(value) {
  if (value === null || value === undefined) return "–";
  return pill(String(value), value >= 200 && value <= 299 ? "ok code" : "bad code");
}

/** Unix seconds to the value of a datetime-local input, in this browser's time zone, and back. */
function toLocalInput(seconds) {
  if (!seconds) return "";
  const date = new Date(seconds * 1000);
  const pad = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
function fromLocalInput(text) {
  const ms = text ? new Date(text).getTime() : NaN;
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

/** A labelled control, with room for a hint and for the server's complaint about it. */
function fld(label, control, { help = null, key = null } = {}) {
  const id = control.id || `f${Math.random().toString(36).slice(2)}`;
  control.id = id;
  return h("div", { class: "fld" }, h("label", { htmlFor: id }, label), control, help && h("p", { class: "help" }, help), key && h("p", { class: "err", data: { err: key } }));
}

/** Puts the server's field messages under their fields; what has no field on screen becomes a toast. */
function showErrors(root, result) {
  for (const slot of root.querySelectorAll("[data-err]")) slot.textContent = "";
  let first = null;
  for (const [key, message] of Object.entries(result.error?.fields ?? {})) {
    const slot = root.querySelector(`[data-err="${CSS.escape(key)}"]`);
    if (!slot) continue;
    slot.textContent = message;
    first ??= slot;
  }
  if (first) first.scrollIntoView({ block: "center", behavior: "smooth" });
  else toast(problem(result));
}

function closeModal() {
  modal?.remove();
  modal = null;
}

function confirmModal(title, text, label, action) {
  closeModal();
  const go = h("button", { class: "btn primary", type: "button", onclick: async () => {
    go.disabled = true;
    await action();
    closeModal();
  } }, label);
  const box = h("div", { class: "modal small", role: "dialog", ariaModal: "true" },
    h("h2", null, title),
    h("p", { class: "note" }, text),
    h("div", { class: "actions" }, h("span", { class: "grow" }), h("button", { class: "btn", type: "button", onclick: closeModal }, "Cancelar"), go));
  modal = h("div", { class: "overlay", onmousedown: (event) => event.target === modal && closeModal() }, box);
  $("modals").append(modal);
  go.focus();
}

function setStatus(state) {
  const texts = { loading: "Conectando…", ok: "Conectado", saving: "Salvando…", slow: "Sem conexão" };
  $("status").dataset.s = state === "ok" ? "cloud" : state === "slow" ? "slow" : "loading";
  $("status-text").textContent = texts[state];
}

/** A call to the API. A person who is no longer signed in, or has lost access, goes back to the front page. */
async function call(method, url, body) {
  const changing = method !== "GET";
  if (changing) setStatus("saving");
  const result = await api(method, url, body);
  setStatus(result.status === 0 ? "slow" : "ok");
  if (result.status === 401 || result.status === 503 || result.error?.code === "no_access") location.assign("/");
  return result;
}

function table(heads, rows) {
  return h("div", { class: "list-wrap" }, h("table", null, h("thead", null, h("tr", null, heads.map((head) => h("th", null, head)))), h("tbody", null, rows)));
}

const blank = (title, text, ...more) => h("div", { class: "blank" }, h("b", null, title), h("br"), text, more);

// ---- The list ----

async function drawList() {
  const root = $("view");
  const mine = ++asked;
  const params = new URLSearchParams({ limit: String(PAGE) });
  if (L.q) params.set("q", L.q);
  if (L.status) params.set("status", L.status);
  if (L.recurring) params.set("recurring", L.recurring);
  if (L.trail.at(-1)) params.set("cursor", L.trail.at(-1));
  const result = await call("GET", `/sends?${params}`);
  if (mine !== asked) return;

  const search = h("input", { type: "search", placeholder: "Buscar por trecho do id ou do endereço", value: L.q, ariaLabel: "Buscar", oninput: () => {
    clearTimeout(search.timer);
    search.timer = setTimeout(() => filter({ q: search.value.trim() }), 300);
  } });
  const filter = (change) => {
    Object.assign(L, change, { trail: [null] });
    drawList().then(() => {
      if (!("q" in change)) return;
      const input = $("view").querySelector("input[type=search]");
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    });
  };
  const select = (key, label, options) => h("select", { ariaLabel: label, onchange: (event) => filter({ [key]: event.target.value }) },
    options.map(([value, text]) => h("option", { value, selected: L[key] === value }, text)));
  const filtered = L.q || L.status || L.recurring;

  const head = h("div", { class: "head" },
    h("div", null, h("h2", null, "Disparos"), h("p", { class: "lead" }, "Requisições HTTPS agendadas: cada uma é enviada no seu horário, repetida em caso de falha e, se for recorrente, de tempos em tempos.")),
    h("div", { class: "actions" }, h("a", { class: "btn", href: "#/credenciais" }, "Credenciais"), h("a", { class: "btn primary w", href: "#/novo" }, icon("plus"), "Novo disparo")));
  const filters = h("div", { class: "filters" },
    search,
    select("status", "Estado", [["", "Todos os estados"], ...Object.entries(STATES).map(([value, [text]]) => [value, text])]),
    select("recurring", "Tipo", [["", "Únicos e recorrentes"], ["true", "Só recorrentes"], ["false", "Só únicos"]]),
    h("button", { class: "btn", type: "button", onclick: () => drawList() }, "Atualizar"));

  if (!result.ok) return fill(root, head, filters, blank("Não foi possível carregar a lista.", problem(result)));
  const { sends, next_cursor: next } = result.data;
  const rows = sends.map((send) => h("tr", null,
    h("td", null, h("a", { class: "id", href: `#/s/${encodeURIComponent(send.id)}` }, send.id), send.comment && h("span", { class: "sub2" }, send.comment), h("span", { class: "sub2" }, `por ${send.created_by}`)),
    h("td", { class: "url" }, pill(send.method, "code"), " ", send.url),
    h("td", null, statePill(send.status)),
    h("td", null, when(send.next_run)),
    h("td", null, every(send.recurrence)),
    h("td", null, statusCode(send.last_status_code))));
  const pager = (L.trail.length > 1 || next) && h("div", { class: "pager" },
    h("button", { class: "btn", type: "button", disabled: L.trail.length < 2, onclick: () => {
      L.trail.pop();
      drawList().then(() => scrollTo({ top: 0 }));
    } }, icon("left"), "Anterior"),
    h("span", { class: "muted" }, `Página ${L.trail.length}`),
    h("button", { class: "btn", type: "button", disabled: !next, onclick: () => {
      L.trail.push(next);
      drawList().then(() => scrollTo({ top: 0 }));
    } }, "Próxima", icon("right")));

  fill(root, head, filters,
    sends.length > 0 ? table(["Id", "Destino", "Estado", "Próxima execução", "Recorrência", "Último status"], rows)
      : filtered ? blank("Nada encontrado.", "Nenhum disparo combina com a busca e os filtros.")
        : blank("Nenhum disparo ainda.", "Cadastre o primeiro aqui, ou pela API com POST /sends.", canEdit() && [h("br"), h("a", { class: "btn primary", href: "#/novo" }, icon("plus"), "Novo disparo")]),
    pager);
}

// ---- The form ----

function drawForm(send) {
  const editing = send !== null;
  const input = (attrs) => h("input", attrs);
  const number = (value, min, max) => input({ type: "number", min, max, step: 1, value: value ?? "", inputMode: "numeric" });
  const opt = (value, text, current) => h("option", { value, selected: value === current }, text);
  const whole = (control) => (control.value.trim() === "" ? null : Number(control.value));

  const id = input({ type: "text", value: send?.id ?? "", disabled: editing, placeholder: "mensagem-caso-3", maxLength: 128, autocomplete: "off", spellcheck: false });
  const url = input({ type: "url", value: send?.url ?? "", placeholder: "https://app-de-envio.com.br/send/", spellcheck: false });
  const method = h("select", null, ["POST", "GET", "PUT", "PATCH", "DELETE"].map((name) => opt(name, name, send?.method ?? "POST")));
  const body = h("textarea", { class: "codearea", rows: 6, spellcheck: false, placeholder: '{"mensagem":"o seu processo teve um novo andamento"}' }, send?.body ?? "");
  // A send being edited keeps its time unless the person changes it: only then is the schedule started over.
  const startedAt = editing ? toLocalInput(send.time) : "";
  const time = input({ type: "datetime-local", step: 1, value: startedAt });
  const repeat = input({ type: "checkbox", checked: Boolean(send?.recurrence) });
  const everyN = number(send?.recurrence?.every ?? 1, 1);
  const unit = h("select", null, Object.entries(UNITS).map(([value, [, many]]) => opt(value, many, send?.recurrence?.unit ?? "hours")));
  const endTime = input({ type: "datetime-local", step: 1, value: toLocalInput(send?.recurrence?.end_time) });
  const maxRuns = number(send?.recurrence?.max_runs, 1);
  const timeout = number(send?.timeout ?? 30, 1, 300);
  const trys = number(send?.retry?.max_trys ?? 1, 1, 20);
  const delay = number(send?.retry?.delay ?? 30, 1, 86400);
  const backoff = h("select", null, opt("fixed", "Fixo: sempre a mesma espera", send?.retry?.backoff ?? "fixed"), opt("exponential", "Exponencial: a espera dobra a cada tentativa", send?.retry?.backoff));
  const failure = input({ type: "url", value: send?.on_failure_url ?? "", placeholder: "https://app-de-envio.com.br/falhas/", spellcheck: false });

  const comment = h("textarea", { rows: 2, maxlength: 500, placeholder: "O que é este disparo e para que serve" }, send?.comment ?? "");

  /** An editable list of headers. Stored ones come with the mask in place of their values. */
  const headerList = (stored) => {
    const rows = h("div", null);
    const add = (name = "", value = "") => {
      const row = h("div", { class: "hdr-row" },
        input({ type: "text", value: name, placeholder: "Authorization", ariaLabel: "Nome do header", spellcheck: false, autocomplete: "off" }),
        input({ type: "text", value, placeholder: "Bearer …", ariaLabel: "Valor do header", spellcheck: false, autocomplete: "off" }),
        h("button", { class: "icon-btn", type: "button", ariaLabel: "Remover header", title: "Remover", onclick: () => row.remove() }, icon("x")));
      rows.append(row);
    };
    for (const name of Object.keys(stored ?? {})) add(name, MASK);
    const read = () => {
      const headers = {};
      for (const row of rows.children) {
        const [name, value] = [...row.querySelectorAll("input")].map((field) => field.value);
        if (name.trim() !== "") headers[name.trim()] = value;
      }
      return headers;
    };
    return { rows, read, button: h("button", { class: "btn sm", type: "button", onclick: () => add() }, icon("plus"), "Adicionar header") };
  };
  const mainHeaders = headerList(send?.headers);

  // The condition: another request, asked before each run, whose answer says whether the send goes out.
  const before = send?.condition ?? null;
  const conditional = input({ type: "checkbox", checked: Boolean(before) });
  const cUrl = input({ type: "url", value: before?.url ?? "", placeholder: "https://api.exemplo.com/versao", spellcheck: false });
  const cMethod = h("select", null, ["GET", "POST", "PUT", "PATCH", "DELETE"].map((name) => opt(name, name, before?.method ?? "GET")));
  const cHeaders = headerList(before?.headers);
  const cBody = h("textarea", { class: "codearea", rows: 3, spellcheck: false }, before?.body ?? "");

  /** One rule, in a row that reads as its sentence: what, (which field or header), how, (which value). */
  const ruleEditor = (stored) => {
    const [kind, name] = split(stored?.what);
    const rWhat = h("select", { ariaLabel: "O que olhar na resposta" }, Object.entries(WHATS).map(([value, text]) => opt(value, text, kind)));
    const rName = input({ type: "text", value: name, spellcheck: false, autocomplete: "off" });
    const rIs = h("select", { ariaLabel: "Comparação" });
    const rValue = input({ type: "text", value: stored?.value ?? "", ariaLabel: "Valor", spellcheck: false, autocomplete: "off" });
    const remove = h("button", { class: "icon-btn", type: "button", ariaLabel: "Remover regra", title: "Remover regra" }, icon("x"));
    const errors = ["what", "is", "value"].map((field) => [h("p", { class: "err" }), field]);
    const box = h("div", { class: "rule" }, h("div", { class: "rule-row" }, rWhat, rName, rIs, rValue, remove), errors.map(([slot]) => slot));
    // The comparisons follow what is looked at: an answer only comes or not, a status always exists.
    let listed = null;
    const sync = () => {
      if (rWhat.value !== listed) {
        const options = isFor(rWhat.value);
        const current = listed === null ? stored?.is : rIs.value;
        rIs.replaceChildren(...Object.entries(options).map(([value, text]) => opt(value, text, current in options ? current : Object.keys(options)[0])));
        listed = rWhat.value;
      }
      rName.hidden = rWhat.value !== "field" && rWhat.value !== "header";
      rName.placeholder = rWhat.value === "header" ? "etag" : "data.status";
      rName.ariaLabel = rWhat.value === "header" ? "Nome do header" : "Caminho do campo no JSON";
      rValue.hidden = ALONE.includes(rIs.value);
      rValue.placeholder = rWhat.value === "status" ? "200" : "pronto";
    };
    rWhat.addEventListener("change", sync);
    rIs.addEventListener("change", sync);
    sync();
    const read = () => ({
      what: rName.hidden ? rWhat.value : `${rWhat.value === "field" ? "body" : "header"}.${rName.value.trim()}`,
      is: rIs.value,
      ...(rValue.hidden ? {} : { value: rValue.value }),
    });
    /** The server names a wrong field by the place of its rule: "condition.rules.1.value". */
    const place = (index) => errors.forEach(([slot, field]) => (slot.dataset.err = `condition.rules.${index}.${field}`));
    return { box, remove, read, place };
  };

  const cMatch = h("select", null, Object.entries(MATCH).map(([value, text]) => opt(value, text, before?.match ?? "all")));
  const matchBox = fld("Disparar quando", cMatch, { key: "condition.match" });
  const rulesBox = h("div", { class: "stack" });
  const addButton = h("button", { class: "btn sm", type: "button", onclick: () => addRule() }, icon("plus"), "Adicionar regra");
  let editors = [];
  const syncRules = () => {
    matchBox.hidden = editors.length < 2;
    addButton.hidden = editors.length >= MAX_RULES;
    for (const editor of editors) editor.remove.hidden = editors.length < 2;
  };
  function addRule(stored = null) {
    const editor = ruleEditor(stored);
    editor.remove.addEventListener("click", () => {
      editors = editors.filter((other) => other !== editor);
      editor.box.remove();
      syncRules();
    });
    editors.push(editor);
    rulesBox.append(editor.box);
    syncRules();
  }
  for (const stored of before?.rules ?? [null]) addRule(stored);

  const conditionBox = h("div", { class: "stack" },
    h("div", { class: "row2" },
      fld("Método da consulta", cMethod, { key: "condition.method" }),
      matchBox),
    fld("Endereço a consultar", cUrl, { key: "condition.url", help: "Apenas https:// em endereço público. O tempo limite é o mesmo do disparo." }),
    h("div", { class: "fld" },
      h("span", { class: "lbl" }, "Regras"),
      rulesBox,
      addButton,
      h("p", { class: "help" }, "Cada regra é uma frase sobre a resposta da consulta: o status é igual a 200; o campo ", code("job.state"), " é igual a ", code("done"), "; o header ", code("etag"), " mudou desde a última vez; a resposta não veio."),
      h("p", { class: "help" }, "Um campo do JSON é dito pelo caminho, com as partes separadas por ponto: ", code("data.status"), ", ", code("items.0.name"), ". “Mudou” guarda o primeiro valor e passa a valer quando ele for outro: use com um disparo recorrente."),
      h("p", { class: "err", data: { err: "condition.rules" } })),
    h("div", { class: "fld" },
      h("span", { class: "lbl" }, "Headers da consulta"),
      cHeaders.rows,
      cHeaders.button,
      h("p", { class: "help" }, "Aceitam credenciais, como ", code("Bearer {{NOME}}"), "."),
      h("p", { class: "err", data: { err: "condition.headers" } })),
    fld("Corpo da consulta (opcional)", cBody, { key: "condition.body", help: "Não se usa com GET." }));
  const syncCondition = () => (conditionBox.hidden = !conditional.checked);
  conditional.addEventListener("change", syncCondition);
  syncCondition();
  const readCondition = () => {
    if (!conditional.checked) return null;
    editors.forEach((editor, index) => editor.place(index));
    return {
      url: cUrl.value.trim(), method: cMethod.value, headers: cHeaders.read(), body: cBody.value === "" ? null : cBody.value,
      match: cMatch.value, rules: editors.map((editor) => editor.read()),
    };
  };

  const recurrenceBox = h("div", { class: "stack" },
    h("div", { class: "row2" },
      fld("Repetir a cada", everyN, { key: "recurrence.every" }),
      fld("Unidade", unit, { key: "recurrence.unit" })),
    h("div", { class: "row2" },
      fld("Parar depois de (opcional)", endTime, { key: "recurrence.end_time", help: "Passada esta data, o disparo é concluído." }),
      fld("Máximo de execuções (opcional)", maxRuns, { key: "recurrence.max_runs", help: "Atingido o número, o disparo é concluído." })));
  const syncRepeat = () => (recurrenceBox.hidden = !repeat.checked);
  repeat.addEventListener("change", syncRepeat);
  syncRepeat();

  const collect = () => {
    const data = {
      url: url.value.trim(),
      method: method.value,
      headers: mainHeaders.read(),
      body: body.value === "" ? null : body.value,
      recurrence: repeat.checked ? { every: whole(everyN), unit: unit.value, end_time: fromLocalInput(endTime.value), max_runs: whole(maxRuns) } : null,
      timeout: whole(timeout) ?? 30,
      retry: { max_trys: whole(trys) ?? 1, delay: whole(delay) ?? 30, backoff: backoff.value },
      on_failure_url: failure.value.trim() || null,
      comment: comment.value.trim(),
      condition: readCondition(),
    };
    if (!editing) return { id: id.value.trim(), ...data, time: fromLocalInput(time.value) };
    // Unchanged time and recurrence are left out, so the send keeps the run it is waiting for.
    if (time.value !== startedAt) data.time = fromLocalInput(time.value);
    if (JSON.stringify(data.recurrence) === JSON.stringify(send.recurrence)) delete data.recurrence;
    return data;
  };

  const back = editing ? `#/s/${encodeURIComponent(send.id)}` : "#/";
  const submit = h("button", { class: "btn primary", type: "submit" }, editing ? "Salvar alterações" : "Cadastrar disparo");
  const form = h("form", { class: "form", novalidate: true, onsubmit: async (event) => {
    event.preventDefault();
    submit.disabled = true;
    const data = collect();
    const result = editing ? await call("PATCH", path(send.id), data) : await call("POST", "/sends", data);
    submit.disabled = false;
    if (!result.ok) return showErrors(form, result);
    toast(editing ? "Disparo alterado." : "Disparo cadastrado.");
    location.hash = `#/s/${encodeURIComponent(result.data.id)}`;
  } },
    h("section", { class: "panel" },
      h("h3", null, "Requisição"),
      fld("Id", id, { key: "id", help: editing ? "O id não muda." : "Único. Letras minúsculas, números, - e _, até 128 caracteres." }),
      fld("Comentário (opcional)", comment, { key: "comment", help: "Diz o que é este id. Aparece na lista e é encontrado pela busca. Até 500 caracteres." }),
      h("div", { class: "row2" },
        fld("Método", method, { key: "method" }),
        fld("Tempo limite (segundos)", timeout, { key: "timeout", help: "Sem resposta nesse tempo, a tentativa conta como falha." })),
      fld("Endereço de destino", url, { key: "url", help: "Apenas https:// em endereço público." }),
      h("div", { class: "fld" },
        h("span", { class: "lbl" }, "Headers"),
        mainHeaders.rows,
        mainHeaders.button,
        h("p", { class: "help" }, editing ? `Os valores guardados não são mostrados. Deixe ${MASK} para manter o valor, ou digite um novo.` : "Os valores ficam guardados e nunca mais são mostrados."),
        h("p", { class: "help" }, "Para um token, prefira uma credencial: escreva ", code("Bearer {{NOME}}"), " e cadastre o valor em ", h("a", { href: "#/credenciais" }, "Credenciais"), ". Trocar o token lá vale para todos os disparos que o usam."),
        h("p", { class: "err", data: { err: "headers" } })),
      fld("Corpo", body, { key: "body", help: "Enviado como está, até 64 KB. {{NOME}} é trocado pelo valor da credencial com esse nome na hora do envio." })),
    h("section", { class: "panel" },
      h("h3", null, "Quando"),
      fld("Primeiro disparo", time, { key: "time", help: "No horário deste navegador. Em branco, dispara assim que for cadastrado." }),
      h("label", { class: "check" }, repeat, "Repetir (disparo recorrente)"),
      recurrenceBox,
      h("p", { class: "err", data: { err: "recurrence" } })),
    h("section", { class: "panel" },
      h("h3", null, "Condição (opcional)"),
      h("p", { class: "help" }, "Antes de cada execução, o sistema consulta outro endereço e só dispara se a resposta atender à regra. Serve para encadear: disparar quando um repositório mudar, quando um serviço ficar pronto, quando outro sistema responder algo."),
      h("label", { class: "check" }, conditional, "Só disparar se uma condição for atendida"),
      conditionBox,
      h("p", { class: "help" }, "Uma execução em que a condição não é atendida não faz a requisição, aparece no histórico como “Não disparou” e não conta no máximo de execuções. Um disparo único consulta uma vez só."),
      h("p", { class: "help" }, "Para repassar ao destino o que a consulta respondeu, escreva no corpo ou em um header do disparo o mesmo nome que as regras usam: ", code("{{condition.status}}"), ", ", code("{{condition.body}}"), " (o corpo inteiro), ", code("{{condition.body.data.id}}"), " (um campo do JSON) ou ", code("{{condition.header.etag}}"), "."),
      h("p", { class: "err", data: { err: "condition" } })),
    h("section", { class: "panel" },
      h("h3", null, "Se falhar"),
      h("p", { class: "help" }, "Sucesso é qualquer resposta 2xx. Outro status, erro de rede ou tempo esgotado conta como falha."),
      h("div", { class: "row2" },
        fld("Tentativas por execução", trys, { key: "retry.max_trys", help: "1 = sem nova tentativa." }),
        fld("Espera entre tentativas (segundos)", delay, { key: "retry.delay" })),
      fld("Espera", backoff, { key: "retry.backoff" }),
      fld("Avisar neste endereço quando esgotar as tentativas (opcional)", failure, { key: "on_failure_url", help: "Recebe um POST com id, attempts, last_status_code e failed_at." })),
    h("div", { class: "actions" }, submit, h("a", { class: "btn", href: back }, "Cancelar")));

  fill($("view"),
    h("a", { class: "back", href: back }, icon("left", 14), editing ? send.id : "Disparos"),
    h("div", { class: "head" }, h("h2", null, editing ? "Editar disparo" : "Novo disparo")),
    form);
  (editing ? url : id).focus();
}

// ---- One send ----

async function drawSend(id, editing) {
  const root = $("view");
  const mine = ++asked;
  const result = await call("GET", path(id));
  if (mine !== asked) return;
  const back = h("a", { class: "back", href: "#/" }, icon("left", 14), "Disparos");
  if (!result.ok) {
    return fill(root, back, result.status === 404
      ? blank("Disparo não encontrado.", "Ele pode ter sido excluído, ou concluído há mais de 30 dias.")
      : blank("Não foi possível abrir o disparo.", problem(result)));
  }
  const send = result.data;
  const waiting = send.status === "agendado" || send.status === "pausado";
  if (editing) {
    if (canEdit() && waiting) return drawForm(send);
    location.hash = `#/s/${encodeURIComponent(id)}`;
    return;
  }

  const act = async (verb, done) => {
    const answer = await call("POST", path(id, `/${verb}`));
    toast(answer.ok ? done : problem(answer));
    drawSend(id, false);
  };
  const actions = h("div", { class: "actions w" },
    (send.status === "agendado" || send.status === "executando") && h("button", { class: "btn", type: "button", onclick: () => act("pause", "Disparo pausado.") }, "Pausar"),
    send.status === "pausado" && h("button", { class: "btn primary", type: "button", onclick: () => act("resume", "Disparo retomado.") }, "Retomar"),
    waiting && h("a", { class: "btn", href: `#/s/${encodeURIComponent(id)}/editar` }, icon("edit"), "Editar"),
    h("button", { class: "btn danger", type: "button", onclick: () =>
      confirmModal("Excluir disparo", `Excluir "${id}"? O agendamento e o histórico são apagados, e isso não pode ser desfeito.`, "Excluir", async () => {
        const answer = await call("DELETE", path(id));
        if (!answer.ok) return toast(problem(answer));
        toast("Disparo excluído.");
        location.hash = "#/";
      }) }, "Excluir"));

  const retry = send.retry.max_trys === 1 ? "Sem nova tentativa"
    : `Até ${send.retry.max_trys} tentativas, espera de ${send.retry.delay} s${send.retry.backoff === "exponential" ? " que dobra a cada tentativa" : ""}`;
  const recurrence = send.recurrence
    ? [every(send.recurrence), send.recurrence.max_runs && `, no máximo ${send.recurrence.max_runs} execuções`, send.recurrence.end_time && `, até ${when(send.recurrence.end_time)}`]
    : "Disparo único";
  const item = (name, ...value) => [h("dt", null, name), h("dd", null, value)];
  const headers = Object.keys(send.headers);
  const condition = send.condition;

  fill(root, back,
    h("div", { class: "head" }, h("div", null, h("h2", { class: "mono" }, send.id), h("p", { class: "lead" }, statePill(send.status), ` Cadastrado por ${send.created_by} em ${when(send.created_at)}.`), send.comment && h("p", { class: "lead" }, send.comment)), actions),
    h("div", { class: "split" },
      h("section", { class: "panel" },
        h("h3", null, "Requisição"),
        h("dl", { class: "kv" },
          item("Destino", pill(send.method, "code"), " ", send.url),
          item("Headers", headers.length === 0 ? "Nenhum" : headers.map((name) => h("div", { class: "mono" }, `${name}: ${MASK}`))),
          item("Tempo limite", `${send.timeout} s`),
          item("Se falhar", retry),
          item("Aviso de falha", send.on_failure_url ?? "Nenhum")),
        send.body !== null && [h("p", { class: "sub" }, "Corpo"), h("pre", { class: "code" }, send.body)],
        condition && [
          h("h3", null, "Condição"),
          h("dl", { class: "kv" },
            item("Consulta", pill(condition.method, "code"), " ", condition.url),
            item("Regra", rule(condition)),
            Object.keys(condition.headers).length > 0 && item("Headers", Object.keys(condition.headers).map((name) => h("div", { class: "mono" }, `${name}: ${MASK}`)))),
          condition.body !== null && [h("p", { class: "sub" }, "Corpo da consulta"), h("pre", { class: "code" }, condition.body)]]),
      h("section", { class: "panel" },
        h("h3", null, "Agenda"),
        h("dl", { class: "kv" },
          item("Recorrência", recurrence),
          item("Primeiro disparo", when(send.time)),
          item("Próxima execução", send.status === "pausado" ? "Pausado" : when(send.next_run)),
          send.recurrence && item("Execuções feitas", String(send.runs_done)),
          send.attempt > 0 && item("Tentativas nesta execução", String(send.attempt)),
          item("Último status", statusCode(send.last_status_code)),
          send.finished_at && item("Finalizado em", when(send.finished_at), h("span", { class: "sub2" }, "Será excluído 30 dias depois."))))),
    h("div", { class: "group-title" }, h("h3", null, "Histórico de execuções"), h("span", { class: "grow" }), h("button", { class: "btn sm", type: "button", onclick: () => drawSend(id, false) }, "Atualizar")),
    h("p", { class: "lead" }, "Cada tentativa dos últimos 30 dias, e cada execução que a condição segurou. Clique em uma linha para ver a resposta do destino."),
    h("div", { id: "history" }));
  drawHistory(id, [null]);
}

async function drawHistory(id, trail) {
  const params = new URLSearchParams({ limit: String(PAGE) });
  if (trail.at(-1)) params.set("cursor", trail.at(-1));
  const result = await call("GET", path(id, `/executions?${params}`));
  const root = $("history");
  if (!root) return;
  if (!result.ok) return fill(root, blank("Não foi possível carregar o histórico.", problem(result)));
  const { executions, next_cursor: next } = result.data;
  if (executions.length === 0 && trail.length === 1) return fill(root, blank("Nenhuma execução ainda.", "As tentativas aparecem aqui assim que o disparo for feito."));

  const rows = executions.flatMap((row) => {
    const ok = row.status_code !== null && row.status_code >= 200 && row.status_code <= 299;
    const detail = h("tr", { class: "more", hidden: true }, h("td", { colSpan: 6 },
      row.condition && h("p", { class: "note" }, h("b", null, "Condição: "), row.condition, row.condition_status_code !== null && ` (status ${row.condition_status_code})`),
      row.skipped && h("p", { class: "note" }, "A requisição ao destino não foi feita."),
      row.error && h("p", { class: "note" }, h("b", null, "Erro: "), row.error),
      row.response_body ? h("pre", { class: "code" }, row.response_body) : !row.error && !row.skipped && h("p", { class: "note" }, "A resposta veio sem corpo."),
      h("p", { class: "help" }, `Previsto para ${when(row.scheduled_at)}.`)));
    const line = h("tr", { class: "click", tabIndex: 0, onclick: () => (detail.hidden = !detail.hidden), onkeydown: (event) => event.key === "Enter" && (detail.hidden = !detail.hidden) },
      h("td", null, when(row.started_at)),
      h("td", { class: "mono" }, String(row.run)),
      h("td", { class: "mono" }, row.skipped ? "–" : String(row.attempt)),
      h("td", null, row.skipped ? pill("Não disparou", "warn") : ok ? pill("Sucesso", "ok") : pill("Falha", "bad")),
      h("td", null, row.skipped ? (row.condition ?? "–") : row.status_code === null ? (row.error ?? "–") : statusCode(row.status_code)),
      h("td", { class: "mono" }, `${row.duration_ms} ms`));
    return [line, detail];
  });
  fill(root,
    table(["Início", "Execução", "Tentativa", "Resultado", "Status", "Duração"], rows),
    (trail.length > 1 || next) && h("div", { class: "pager" },
      h("button", { class: "btn", type: "button", disabled: trail.length < 2, onclick: () => drawHistory(id, trail.slice(0, -1)) }, icon("left"), "Mais recentes"),
      h("button", { class: "btn", type: "button", disabled: !next, onclick: () => drawHistory(id, [...trail, next]) }, "Mais antigas", icon("right"))));
}

// ---- Credentials ----

async function drawCredentials() {
  const root = $("view");
  const mine = ++asked;
  const result = await call("GET", "/credentials");
  if (mine !== asked) return;
  const back = h("a", { class: "back", href: "#/" }, icon("left", 14), "Disparos");
  const head = h("div", { class: "head" }, h("div", null, h("h2", null, "Credenciais"),
    h("p", { class: "lead" }, "Tokens e chaves guardados uma vez e usados nos disparos pelo nome: escreva ", code("{{NOME}}"), " no valor de um header ou no corpo, e o nome é trocado pelo valor na hora de cada envio. O valor nunca mais é mostrado, para ninguém.")));
  if (!result.ok) return fill(root, back, head, blank("Não foi possível carregar as credenciais.", problem(result)));

  const save = async (form, name, value) => {
    const answer = await call("PUT", `/credentials/${encodeURIComponent(name)}`, { value });
    if (!answer.ok) return showErrors(form, answer);
    toast(`Credencial ${name} salva.`);
    drawCredentials();
  };
  const name = h("input", { type: "text", placeholder: "TOKEN_DO_APP", maxLength: 64, autocomplete: "off", spellcheck: false, oninput: () => (name.value = name.value.toUpperCase()) });
  const value = h("input", { type: "password", placeholder: "O valor do token ou da chave", autocomplete: "new-password" });
  const bar = h("form", { class: "addbar w", onsubmit: (event) => {
    event.preventDefault();
    save(bar, name.value.trim(), value.value);
  } },
    fld("Nome", name, { key: "name", help: "Maiúsculas, números e _." }),
    fld("Valor", value, { key: "value" }),
    h("button", { class: "btn primary", type: "submit" }, icon("plus"), "Salvar"));

  const rows = result.data.credentials.map((row) => h("tr", null,
    h("td", { class: "mono" }, `{{${row.name}}}`),
    h("td", null, row.updated_by, h("span", { class: "sub2" }, when(row.updated_at))),
    h("td", { class: "acts" },
      h("button", { class: "btn sm w", type: "button", onclick: () => {
        name.value = row.name;
        value.value = "";
        value.focus();
        toast(`Digite o novo valor de ${row.name} e salve.`);
      } }, "Trocar valor"),
      h("button", { class: "btn sm danger w", type: "button", onclick: () =>
        confirmModal("Excluir credencial", `Excluir ${row.name}? Os disparos que usam {{${row.name}}} passam a falhar, sem fazer a requisição, até ela ser cadastrada de novo.`, "Excluir", async () => {
          const answer = await call("DELETE", `/credentials/${encodeURIComponent(row.name)}`);
          toast(answer.ok ? "Credencial excluída." : problem(answer));
          drawCredentials();
        }) }, "Excluir"))));

  fill(root, back, head, bar,
    rows.length > 0 ? table(["Como usar", "Alterada por", ""], rows) : blank("Nenhuma credencial.", "Cadastre a primeira para usá-la nos disparos."));
}

// ---- Start ----

function route() {
  closeModal();
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "novo") return canEdit() ? drawForm(null) : (location.hash = "#/");
  if (parts[0] === "credenciais") return drawCredentials();
  if (parts[0] === "s" && parts[1]) return drawSend(parts[1], parts[2] === "editar");
  return drawList();
}

function applyTheme() {
  const saved = localStorage.getItem("es-theme") ?? "";
  if (saved) document.documentElement.dataset.theme = saved;
  else delete document.documentElement.dataset.theme;
  const dark = saved ? saved === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  fill($("theme"), icon(dark ? "sun" : "moon", 18));
}

$("theme").addEventListener("click", () => {
  const saved = localStorage.getItem("es-theme") ?? "";
  const dark = saved ? saved === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  localStorage.setItem("es-theme", dark ? "light" : "dark");
  applyTheme();
});
$("logout").addEventListener("click", async () => {
  await api("POST", "/logout");
  location.assign("/saiu");
});
addEventListener("hashchange", route);
addEventListener("keydown", (event) => event.key === "Escape" && closeModal());

applyTheme();
call("GET", "/me").then((result) => {
  if (!result.ok) return toast(problem(result));
  me = result.data;
  document.body.classList.toggle("ro", !canEdit());
  fill($("me"), h("span", { class: "who-name", title: me.email }, me.username), pill(me.admin ? "Administrador" : canEdit() ? "Edita" : "Só consulta"));
  const banner = $("banner");
  banner.hidden = canEdit();
  if (!canEdit()) fill(banner, h("span", null, h("b", null, "Você só consulta. "), "Para cadastrar ou alterar disparos, peça a permissão ", code("writeAll"), " a um administrador do Chancela."));
  route();
});
