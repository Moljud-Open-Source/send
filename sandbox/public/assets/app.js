import { $, h, api, fill, icon, problem, toast } from "./ui.js";

// The panel: the list of sends, the form to register or edit one, and the page of one
// send with its history. It calls the same API the services call (/sends…), with the
// cookie from the sign-in. Whatever comes from the server goes on the page as text.
// What a person may do is decided by the server: here it only hides buttons.

const STATES = { agendado: ["Agendado", ""], executando: ["Executando", "warn"], concluido: ["Concluído", "ok"], falho: ["Falhou", "bad"], pausado: ["Pausado", "warn"] };
const UNITS = { minutes: ["minuto", "minutos"], hours: ["hora", "horas"], days: ["dia", "dias"], weeks: ["semana", "semanas"] };
const MASK = "********"; // what the API shows instead of a header's value; sent back, it keeps the value
/** How a header or the body of the expected answer compares with a value. */
const IS = {
  equal: "é igual a", not_equal: "é diferente de", contains: "contém", not_contains: "não contém", starts_with: "começa com", ends_with: "termina com",
  above: "é maior que", at_least: "é maior ou igual a", below: "é menor que", at_most: "é menor ou igual a",
  present: "existe", absent: "não existe", changed: "mudou desde a última vez",
};
/** These compare with nothing: there is no value. */
const ALONE = ["present", "absent", "changed"];
const ON = { match: "A resposta for a esperada", mismatch: "A resposta não for a esperada, ou não vier (alerta)" };
const MAX_COMPARES = 10;
const MAX_REQUESTS = 20; // how many requests one send may make
const METHODS = ["POST", "GET", "PUT", "PATCH", "DELETE"];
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

/** The answer a condition expects, part by part, in words. */
function expected(condition) {
  const { status, headers, body } = condition.expect;
  const how = (one) => [" ", IS[one.is] ?? one.is, one.value !== null && [" ", code(one.value)]];
  const parts = [
    status && (status.min === status.max ? ["o status é ", code(String(status.min))] : ["o status está entre ", code(String(status.min)), " e ", code(String(status.max))]),
    ...headers.map((one) => ["o header ", code(one.name), how(one)]),
    ...body.map((one) => [one.field === null ? "o corpo" : ["o campo ", code(one.field)], how(one)]),
  ].filter(Boolean);
  return [
    condition.on === "mismatch" ? "Dispara quando a resposta não é esta, ou não vem:" : "Dispara quando a resposta é esta:",
    h("ul", { class: "rules" }, parts.map((part) => h("li", null, part))),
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

// ---- Export and import ----

/** What defines a send: what POST /sends takes. The rest of what the API shows is its state. */
const SCHEMA = ["id", "url", "method", "headers", "body", "requests", "time", "recurrence", "timeout", "retry", "on_failure_url", "comment", "condition"];
const MAX_IMPORT = 1024 * 1024;
const MAX_BATCH = 200; // how many sends one batch file may have
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** Downloads the definition of a send as a JSON file. Header values come masked, as the API shows them. */
async function exportSchema(id) {
  const result = await call("GET", path(id));
  if (!result.ok) return toast(problem(result));
  // A send with several requests is defined by its list: the first one, shown also as the send's own, is not said twice.
  const own = result.data.requests ? ["url", "method", "headers", "body"] : ["requests"];
  const schema = Object.fromEntries(SCHEMA.filter((key) => key in result.data && !own.includes(key)).map((key) => [key, result.data[key]]));
  const link = h("a", { href: URL.createObjectURL(new Blob([`${JSON.stringify(schema, null, 2)}\n`], { type: "application/json" })), download: `${id}.json` });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  toast("Schema exportado. Os valores dos headers não vão no arquivo.");
}

/** What was read from a file, in the shape the form fills itself from, or null when it is not a send. */
function draftOf(data) {
  if (!isObject(data)) return null;
  const text = (value) => (typeof value === "string" ? value : value === null || value === undefined ? null : isObject(value) || Array.isArray(value) ? JSON.stringify(value) : String(value));
  const number = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  // A masked value is one the export did not carry: the person types it again.
  const headers = (value) => Object.fromEntries(Object.entries(isObject(value) ? value : {}).map(([name, one]) => [name, one === MASK ? "" : (text(one) ?? "")]));
  const compares = (list, key) => (Array.isArray(list) ? list : []).filter(isObject).slice(0, MAX_COMPARES).map((one) => ({ [key]: text(one[key]), is: text(one.is) ?? "equal", value: text(one.value) }));
  const recurrence = isObject(data.recurrence) ? data.recurrence : null;
  const retry = isObject(data.retry) ? data.retry : null;
  const condition = isObject(data.condition) ? data.condition : null;
  const expect = isObject(condition?.expect) ? condition.expect : {};
  const status = isObject(expect.status) ? { min: number(expect.status.min), max: number(expect.status.max) } : null;
  const request = (one) => ({ url: text(one.url) ?? "", method: text(one.method), headers: headers(one.headers), body: text(one.body) });
  const requests = Array.isArray(data.requests) ? data.requests.filter(isObject).slice(0, MAX_REQUESTS).map(request) : [];
  return {
    id: text(data.id) ?? "", ...request(data), requests: requests.length > 0 ? requests : null,
    time: number(data.time),
    recurrence: recurrence && { every: number(recurrence.every), unit: text(recurrence.unit), end_time: number(recurrence.end_time), max_runs: number(recurrence.max_runs) },
    timeout: number(data.timeout),
    retry: retry && { max_trys: number(retry.max_trys), delay: number(retry.delay), backoff: text(retry.backoff) },
    on_failure_url: text(data.on_failure_url), comment: text(data.comment) ?? "",
    condition: condition && {
      url: text(condition.url) ?? "", method: text(condition.method), headers: headers(condition.headers), body: text(condition.body), on: text(condition.on),
      expect: { status: status && status.min !== null ? status : null, headers: compares(expect.headers, "name"), body: compares(expect.body, "field") },
    },
  };
}

/** Reads a JSON file with the definition of a send and opens the form filled with it. Nothing is registered yet. */
async function importFile(file) {
  if (!file) return;
  if (file.size > MAX_IMPORT) return toast("Arquivo grande demais: o limite é 1 MB.");
  let draft = null;
  try {
    draft = draftOf(JSON.parse(await file.text()));
  } catch {
    return toast("O arquivo não é um JSON válido.");
  }
  if (!draft) return toast("O JSON deve ser um objeto com os campos de um disparo.");
  drawForm(null, draft);
  const blanks = [...(draft.requests ?? [draft]), draft.condition ?? {}].some((one) => Object.values(one.headers ?? {}).includes(""));
  toast(blanks ? "JSON importado. Preencha os valores dos headers: eles não vão no arquivo." : "JSON importado. Confira os campos e cadastre.");
}

/** One send of a batch file as `POST /sends` takes it, or the reason it cannot be registered as it is. */
function batchItem(data) {
  if (!isObject(data)) return { id: "", why: "Não é um objeto com os campos de um disparo." };
  const id = typeof data.id === "string" ? data.id : "";
  // Like an export: a send with several requests is defined by its list, and what the API shows of its state is left out.
  const own = Array.isArray(data.requests) ? ["url", "method", "headers", "body"] : ["requests"];
  const body = Object.fromEntries(SCHEMA.filter((key) => key in data && !own.includes(key)).map((key) => [key, data[key]]));
  // Nobody is there to type a masked value again, and sent as it is the mask would become the header's value.
  const parts = [...(Array.isArray(body.requests) ? body.requests : [body]), body.condition].filter(isObject);
  if (parts.some((one) => isObject(one.headers) && Object.values(one.headers).includes(MASK))) {
    return { id, why: `Tem header com o valor mascarado (${MASK}): escreva o valor, ou use uma credencial como {{NOME}}.` };
  }
  return { id, body };
}

/**
 * Reads a JSON file that is a list of sends and, once confirmed, registers them one by one with `POST /sends`.
 * One that is refused does not stop the others: at the end, the modal says what happened to each.
 */
async function importBatch(file) {
  if (!file) return;
  if (file.size > MAX_IMPORT) return toast("Arquivo grande demais: o limite é 1 MB.");
  let list = null;
  try {
    list = JSON.parse(await file.text());
  } catch {
    return toast("O arquivo não é um JSON válido.");
  }
  if (!Array.isArray(list) || list.length === 0) return toast("O JSON deve ser uma lista de disparos: [{ … }, { … }].");
  if (list.length > MAX_BATCH) return toast(`Disparos demais em um arquivo: o limite é ${MAX_BATCH}.`);
  const items = list.map(batchItem);
  const seen = new Set();
  for (const item of items) {
    if (item.body && item.id && seen.has(item.id)) Object.assign(item, { body: null, why: "Este id aparece mais de uma vez no arquivo." });
    seen.add(item.id);
  }

  closeModal();
  const text = h("p", { class: "note" }, `O arquivo tem ${items.length} ${items.length === 1 ? "disparo" : "disparos"}. Cada um é cadastrado como está no arquivo, sem passar pelo formulário. Um id que já existe não é alterado.`);
  const rows = h("div", { class: "batch", hidden: true });
  const cancel = h("button", { class: "btn", type: "button", onclick: closeModal }, "Cancelar");
  const go = h("button", { class: "btn primary", type: "button", onclick: async () => {
    const mine = modal;
    go.hidden = cancel.hidden = true;
    rows.hidden = false;
    let made = 0;
    for (const [place, item] of items.entries()) {
      // Closed with Esc in the middle: the rest of the file is not registered.
      if (modal !== mine) return toast(`Importação interrompida: ${made} de ${items.length} cadastrados.`);
      text.textContent = `Cadastrando ${place + 1} de ${items.length}…`;
      let kind = "bad";
      let said = item.why;
      if (item.body) {
        const result = await call("POST", "/sends", item.body);
        const fields = Object.entries(result.error?.fields ?? {});
        if (result.ok) [kind, said, made] = ["ok", "Cadastrado", made + 1];
        else if (result.status === 409) [kind, said] = ["warn", "Já existe: não foi alterado."];
        else said = fields.length > 0 ? fields.map(([name, message]) => `${name}: ${message}`).join(" ") : problem(result);
      }
      rows.append(h("div", null, h("span", { class: "id" }, item.id || `(item ${place + 1}, sem id)`), pill(kind === "ok" ? "Cadastrado" : kind === "warn" ? "Já existe" : "Recusado", kind), kind === "bad" && h("span", { class: "note" }, said)));
      rows.lastChild.scrollIntoView({ block: "nearest" });
    }
    text.textContent = `${made} de ${items.length} ${items.length === 1 ? "disparo cadastrado" : "disparos cadastrados"}.${made < items.length ? " Corrija os recusados no arquivo e importe de novo: os que já existem são deixados como estão." : ""}`;
    cancel.textContent = "Fechar";
    cancel.hidden = false;
    cancel.focus();
    if (!location.hash || location.hash === "#/") drawList();
  } }, `Cadastrar ${items.length}`);
  const box = h("div", { class: "modal", role: "dialog", ariaModal: "true" }, h("h2", null, "Importar disparos em lote"), text, rows, h("div", { class: "actions" }, h("span", { class: "grow" }), cancel, go));
  // Not closed by a click outside: the report of what was registered would be lost.
  modal = h("div", { class: "overlay" }, box);
  $("modals").append(modal);
  go.focus();
}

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

  const batch = h("input", { type: "file", accept: ".json,application/json", hidden: true, ariaLabel: "Arquivo JSON com a lista de disparos", onchange: () => {
    const [file] = batch.files;
    batch.value = ""; // the same file can be chosen again, once corrected
    importBatch(file);
  } });
  const head = h("div", { class: "head" },
    h("div", null, h("h2", null, "Disparos"), h("p", { class: "lead" }, "Requisições HTTPS agendadas: cada uma é enviada no seu horário, repetida em caso de falha e, se for recorrente, de tempos em tempos.")),
    h("div", { class: "actions" }, batch, h("a", { class: "btn", href: "#/credenciais" }, "Credenciais"),
      h("button", { class: "btn w", type: "button", title: "Cadastrar vários disparos de uma vez, a partir de um JSON que é uma lista deles", onclick: () => batch.click() }, "Importar disparos em lote"),
      h("a", { class: "btn primary w", href: "#/novo" }, icon("plus"), "Novo disparo")));
  const filters = h("div", { class: "filters" },
    search,
    select("status", "Estado", [["", "Todos os estados"], ...Object.entries(STATES).map(([value, [text]]) => [value, text])]),
    select("recurring", "Tipo", [["", "Únicos e recorrentes"], ["true", "Só recorrentes"], ["false", "Só únicos"]]),
    h("button", { class: "btn", type: "button", onclick: () => drawList() }, "Atualizar"));

  if (!result.ok) return fill(root, head, filters, blank("Não foi possível carregar a lista.", problem(result)));
  const { sends, next_cursor: next } = result.data;
  const rows = sends.map((send) => h("tr", null,
    h("td", null, h("a", { class: "id", href: `#/s/${encodeURIComponent(send.id)}` }, send.id), send.comment && h("span", { class: "sub2" }, send.comment), h("span", { class: "sub2" }, `por ${send.created_by}`)),
    h("td", { class: "url" }, pill(send.method, "code"), " ", send.url, send.request_count > 1 && h("span", { class: "sub2" }, `e mais ${send.request_count - 1} ${send.request_count === 2 ? "requisição" : "requisições"}`)),
    h("td", null, statePill(send.status)),
    h("td", null, when(send.next_run)),
    h("td", null, every(send.recurrence)),
    h("td", null, statusCode(send.last_status_code)),
    h("td", { class: "acts" }, h("button", { class: "btn sm", type: "button", title: "Baixar a definição deste disparo em JSON", onclick: () => exportSchema(send.id) }, "Exportar schema"))));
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
    sends.length > 0 ? table(["Id", "Destino", "Estado", "Próxima execução", "Recorrência", "Último status", ""], rows)
      : filtered ? blank("Nada encontrado.", "Nenhum disparo combina com a busca e os filtros.")
        : blank("Nenhum disparo ainda.", "Cadastre o primeiro aqui, ou pela API com POST /sends.", canEdit() && [h("br"), h("a", { class: "btn primary", href: "#/novo" }, icon("plus"), "Novo disparo")]),
    pager);
}

// ---- The form ----

/** The form of a new send (`send` null), filled from an imported `draft` if there is one, or of the send being edited. */
function drawForm(send, draft = null) {
  const editing = send !== null;
  const from = send ?? draft;
  const input = (attrs) => h("input", attrs);
  const number = (value, min, max) => input({ type: "number", min, max, step: 1, value: value ?? "", inputMode: "numeric" });
  const opt = (value, text, current) => h("option", { value, selected: value === current }, text);
  const whole = (control) => (control.value.trim() === "" ? null : Number(control.value));

  const id = input({ type: "text", value: from?.id ?? "", disabled: editing, placeholder: "mensagem-caso-3", maxLength: 128, autocomplete: "off", spellcheck: false });
  // A send being edited keeps its time unless the person changes it: only then is the schedule started over.
  const startedAt = from ? toLocalInput(from.time) : "";
  const time = input({ type: "datetime-local", step: 1, value: startedAt });
  const repeat = input({ type: "checkbox", checked: Boolean(from?.recurrence) });
  const everyN = number(from?.recurrence?.every ?? 1, 1);
  const unit = h("select", null, Object.entries(UNITS).map(([value, [, many]]) => opt(value, many, from?.recurrence?.unit ?? "hours")));
  const endTime = input({ type: "datetime-local", step: 1, value: toLocalInput(from?.recurrence?.end_time) });
  const maxRuns = number(from?.recurrence?.max_runs, 1);
  const timeout = number(from?.timeout ?? 30, 1, 300);
  const trys = number(from?.retry?.max_trys ?? 1, 1, 20);
  const delay = number(from?.retry?.delay ?? 30, 1, 86400);
  const backoff = h("select", null, opt("fixed", "Fixo: sempre a mesma espera", from?.retry?.backoff ?? "fixed"), opt("exponential", "Exponencial: a espera dobra a cada tentativa", from?.retry?.backoff));
  const failure = input({ type: "url", value: from?.on_failure_url ?? "", placeholder: "https://app-de-envio.com.br/falhas/", spellcheck: false });

  const comment = h("textarea", { rows: 2, maxlength: 500, placeholder: "O que é este disparo e para que serve" }, from?.comment ?? "");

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
    for (const [name, value] of Object.entries(stored ?? {})) add(name, editing ? MASK : value);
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

  /**
   * The requests of the send, one card each: where it goes and what it carries. A send has at least one;
   * with several, every run makes them all at the same time.
   */
  const requestList = (stored) => {
    const cards = h("div", { class: "stack" });
    const button = h("button", { class: "btn sm", type: "button", onclick: () => add().url.focus() }, icon("plus"), "Adicionar requisição");
    let list = [];
    const sync = () => {
      button.hidden = list.length >= MAX_REQUESTS;
      list.forEach((card, index) => {
        card.title.textContent = `Requisição ${index + 1}`;
        card.remove.hidden = list.length < 2;
      });
    };
    function add(one = null) {
      const url = input({ type: "url", value: one?.url ?? "", placeholder: "https://app-de-envio.com.br/send/", spellcheck: false });
      const method = h("select", null, METHODS.map((name) => opt(name, name, one?.method ?? "POST")));
      const headers = headerList(one?.headers);
      const body = h("textarea", { class: "codearea", rows: 5, spellcheck: false, placeholder: '{"mensagem":"o seu processo teve um novo andamento"}' }, one?.body ?? "");
      const title = h("p", { class: "sub" });
      const remove = h("button", { class: "btn sm", type: "button" }, "Remover");
      const errors = { url: h("p", { class: "err" }), method: h("p", { class: "err" }), headers: h("p", { class: "err" }), body: h("p", { class: "err" }), whole: h("p", { class: "err" }) };
      const field = (label, control, key) => {
        const made = fld(label, control);
        made.append(errors[key]);
        return made;
      };
      const box = h("div", { class: "request" },
        h("div", { class: "panel-head" }, title, h("span", { class: "grow" }), remove),
        errors.whole,
        h("div", { class: "row2 request-to" }, field("Método", method, "method"), field("Endereço de destino", url, "url")),
        h("div", { class: "fld" }, h("span", { class: "lbl" }, "Headers"), headers.rows, headers.button, errors.headers),
        field("Corpo", body, "body"));
      const card = {
        box, title, remove, url,
        read: () => ({ url: url.value.trim(), method: method.value, headers: headers.read(), body: body.value === "" ? null : body.value }),
        // The server names a wrong field of a list by the place of its request ("requests.1.url"); of a send with one request, by the field alone.
        place: (at) => {
          for (const [key, slot] of Object.entries(errors)) slot.dataset.err = key === "whole" ? (at === "" ? "" : at.slice(0, -1)) : `${at}${key}`;
        },
      };
      remove.addEventListener("click", () => {
        list = list.filter((other) => other !== card);
        box.remove();
        sync();
      });
      list.push(card);
      cards.append(box);
      sync();
      return card;
    }
    for (const one of stored) add(one);
    /** The requests as the API takes them: the send's own fields when it is one, `requests` when they are several. */
    const read = () => {
      // A send that had several keeps being edited by its list, also down to one: the mask of a header is then looked up by its address.
      const several = list.length > 1 || Boolean(send?.requests);
      list.forEach((card, index) => card.place(several ? `requests.${index}.` : ""));
      return several ? { requests: list.map((card) => card.read()) } : list[0].read();
    };
    return { cards, button, read, first: () => list[0] };
  };
  const requests = requestList(from?.requests ?? [from ?? null]);

  // The condition: another request, asked before each run, whose answer says whether the send goes out.
  const before = from?.condition ?? null;
  const conditional = input({ type: "checkbox", checked: Boolean(before) });
  const cUrl = input({ type: "url", value: before?.url ?? "", placeholder: "https://api.exemplo.com/versao", spellcheck: false });
  const cMethod = h("select", null, ["GET", "POST", "PUT", "PATCH", "DELETE"].map((name) => opt(name, name, before?.method ?? "GET")));
  const cHeaders = headerList(before?.headers);
  const cBody = h("textarea", { class: "codearea", rows: 3, spellcheck: false }, before?.body ?? "");

  /**
   * The comparisons of one part of the expected answer ("headers" or "body"), one per row: which header
   * or field, how it compares, with which value. `key` is what a row names: "name" or "field".
   */
  const compareList = (part, key, stored, naming) => {
    const rows = h("div", { class: "stack" });
    const button = h("button", { class: "btn sm", type: "button", onclick: () => add() }, icon("plus"), naming.add);
    let list = [];
    const sync = () => (button.hidden = list.length >= MAX_COMPARES);
    function add(one = null) {
      const rName = input({ type: "text", value: one?.[key] ?? "", placeholder: naming.placeholder, ariaLabel: naming.label, spellcheck: false, autocomplete: "off" });
      const rIs = h("select", { ariaLabel: "Comparação" }, Object.entries(IS).map(([value, text]) => opt(value, text, one?.is ?? "equal")));
      const rValue = input({ type: "text", value: one?.value ?? "", placeholder: "valor", ariaLabel: "Valor", spellcheck: false, autocomplete: "off" });
      const remove = h("button", { class: "icon-btn", type: "button", ariaLabel: "Remover comparação", title: "Remover" }, icon("x"));
      const errors = [key, "is", "value"].map((field) => [h("p", { class: "err" }), field]);
      const box = h("div", null, h("div", { class: "rule-row" }, rName, rIs, rValue, remove), errors.map(([slot]) => slot));
      const row = {
        box,
        read: () => ({ [key]: rName.value.trim() === "" && key === "field" ? null : rName.value.trim(), is: rIs.value, ...(rValue.hidden ? {} : { value: rValue.value }) }),
        // The server names a wrong field by the place of its comparison: "condition.expect.body.1.value".
        place: (index) => errors.forEach(([slot, field]) => (slot.dataset.err = `condition.expect.${part}.${index}.${field}`)),
      };
      const syncRow = () => (rValue.hidden = ALONE.includes(rIs.value));
      rIs.addEventListener("change", syncRow);
      syncRow();
      remove.addEventListener("click", () => {
        list = list.filter((other) => other !== row);
        box.remove();
        sync();
      });
      list.push(row);
      rows.append(box);
      sync();
    }
    for (const one of stored ?? []) add(one);
    const read = () => {
      list.forEach((row, index) => row.place(index));
      return list.map((row) => row.read());
    };
    return { rows, button, read };
  };

  const cOn = h("select", null, Object.entries(ON).map(([value, text]) => opt(value, text, before?.on ?? "match")));
  const cMin = number(before?.expect.status?.min, 100, 599);
  const cMax = number(before?.expect.status && before.expect.status.max !== before.expect.status.min ? before.expect.status.max : null, 100, 599);
  cMin.placeholder = "200";
  cMax.placeholder = "299";
  cMin.ariaLabel = "Status, ou o menor da faixa";
  cMax.ariaLabel = "O maior status da faixa";
  const eHeaders = compareList("headers", "name", before?.expect.headers, { add: "Adicionar header", placeholder: "etag", label: "Nome do header" });
  const eBody = compareList("body", "field", before?.expect.body, { add: "Adicionar comparação", placeholder: "campo (vazio: o corpo todo)", label: "Campo do JSON" });

  const conditionBox = h("div", { class: "stack" },
    h("p", { class: "sub" }, "A consulta"),
    h("div", { class: "row2" },
      fld("Método da consulta", cMethod, { key: "condition.method" }),
      fld("Disparar quando", cOn, { key: "condition.on" })),
    fld("Endereço a consultar", cUrl, { key: "condition.url", help: "Apenas https:// em endereço público. O tempo limite é o mesmo do disparo." }),
    h("div", { class: "fld" },
      h("span", { class: "lbl" }, "Headers da consulta"),
      cHeaders.rows,
      cHeaders.button,
      h("p", { class: "help" }, "Aceitam credenciais, como ", code("Bearer {{NOME}}"), "."),
      h("p", { class: "err", data: { err: "condition.headers" } })),
    fld("Corpo da consulta (opcional)", cBody, { key: "condition.body", help: "Não se usa com GET." }),
    h("p", { class: "sub" }, "A resposta esperada"),
    h("p", { class: "help" }, "Descreva a resposta, parte por parte. Só o que for preenchido é conferido, e tudo o que for preenchido precisa valer."),
    h("p", { class: "err", data: { err: "condition.expect" } }),
    h("div", { class: "fld" },
      h("span", { class: "lbl" }, "Status"),
      h("div", { class: "rule-row" }, cMin, h("span", { class: "sub2" }, "até"), cMax),
      h("p", { class: "help" }, "Um status só (200), ou uma faixa (200 até 299). Em branco, qualquer status serve. Um redirecionamento não é seguido: 301 e 302 chegam como estão."),
      h("p", { class: "err", data: { err: "condition.expect.status" } })),
    h("div", { class: "fld" },
      h("span", { class: "lbl" }, "Headers da resposta"),
      eHeaders.rows,
      eHeaders.button,
      h("p", { class: "err", data: { err: "condition.expect.headers" } })),
    h("div", { class: "fld" },
      h("span", { class: "lbl" }, "Corpo da resposta"),
      eBody.rows,
      eBody.button,
      h("p", { class: "help" }, "Compare o corpo inteiro, ou um campo de um corpo em JSON, dito pelo caminho com as partes separadas por ponto: ", code("data.status"), ", ", code("items.0.name"), "."),
      h("p", { class: "help" }, "“Mudou desde a última vez” guarda o primeiro valor e passa a valer quando ele for outro: use com um disparo recorrente."),
      h("p", { class: "err", data: { err: "condition.expect.body" } })));
  const syncCondition = () => (conditionBox.hidden = !conditional.checked);
  conditional.addEventListener("change", syncCondition);
  syncCondition();
  const readCondition = () => {
    if (!conditional.checked) return null;
    // One status is a range of one; none is any status.
    const [min, max] = [whole(cMin), whole(cMax)];
    return {
      url: cUrl.value.trim(), method: cMethod.value, headers: cHeaders.read(), body: cBody.value === "" ? null : cBody.value, on: cOn.value,
      expect: { status: min === null && max === null ? null : { min: min ?? max, max: max ?? min }, headers: eHeaders.read(), body: eBody.read() },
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
      ...requests.read(),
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

  const picker = h("input", { type: "file", accept: ".json,application/json", hidden: true, ariaLabel: "Arquivo JSON do disparo", onchange: () => importFile(picker.files[0]) });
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
      h("h3", null, "Disparo"),
      fld("Id", id, { key: "id", help: editing ? "O id não muda." : "Único. Letras minúsculas, números, - e _, até 128 caracteres." }),
      fld("Comentário (opcional)", comment, { key: "comment", help: "Diz o que é este id. Aparece na lista e é encontrado pela busca. Até 500 caracteres." })),
    h("section", { class: "panel" },
      h("h3", null, "Requisições"),
      h("p", { class: "help" }, `Um disparo faz uma requisição ou várias, até ${MAX_REQUESTS}, cada uma para o seu endereço. Com várias, todas saem ao mesmo tempo em cada execução, e a execução só é um sucesso quando todas têm sucesso: uma nova tentativa refaz apenas as que falharam.`),
      requests.cards,
      h("div", null, requests.button),
      h("p", { class: "err", data: { err: "requests" } }),
      h("p", { class: "help" }, "Endereços: apenas https:// em endereço público. Corpo: enviado como está; os corpos de todas as requisições somam até 64 KB."),
      h("p", { class: "help" }, editing ? `Os valores guardados dos headers não são mostrados. Deixe ${MASK} para manter o valor, ou digite um novo. Em um disparo com várias requisições, trocar o endereço de uma pede os valores dos headers dela de novo.` : "Os valores dos headers ficam guardados e nunca mais são mostrados."),
      h("p", { class: "help" }, "Para um token, prefira uma credencial: escreva ", code("Bearer {{NOME}}"), " em um header ou ", code("{{NOME}}"), " no corpo, e cadastre o valor em ", h("a", { href: "#/credenciais" }, "Credenciais"), ". O nome é trocado pelo valor na hora do envio, e trocar o token lá vale para todos os disparos que o usam."),
      fld("Tempo limite (segundos)", timeout, { key: "timeout", help: "De cada requisição. Sem resposta nesse tempo, a tentativa conta como falha." })),
    h("section", { class: "panel" },
      h("h3", null, "Quando"),
      fld("Primeiro disparo", time, { key: "time", help: "No horário deste navegador. Em branco, dispara assim que for cadastrado." }),
      h("label", { class: "check" }, repeat, "Repetir (disparo recorrente)"),
      recurrenceBox,
      h("p", { class: "err", data: { err: "recurrence" } })),
    h("section", { class: "panel" },
      h("h3", null, "Condição (opcional)"),
      h("p", { class: "help" }, "Antes de cada execução, o sistema consulta outro endereço e só dispara se a resposta for a esperada (ou, para um alerta, se não for). Serve para encadear: disparar quando um repositório mudar, quando um serviço ficar pronto, quando outro sistema responder algo."),
      h("label", { class: "check" }, conditional, "Só disparar se uma condição for atendida"),
      conditionBox,
      h("p", { class: "help" }, "Uma execução em que a condição não é atendida não faz a requisição, aparece no histórico como “Não disparou” e não conta no máximo de execuções. Um disparo único consulta uma vez só."),
      h("p", { class: "help" }, "Para repassar ao destino o que a consulta respondeu, escreva no corpo ou em um header de qualquer requisição do disparo: ", code("{{condition.status}}"), ", ", code("{{condition.body}}"), " (o corpo inteiro), ", code("{{condition.body.data.id}}"), " (um campo do JSON) ou ", code("{{condition.header.etag}}"), "."),
      h("p", { class: "err", data: { err: "condition" } })),
    h("section", { class: "panel" },
      h("h3", null, "Se falhar"),
      h("p", { class: "help" }, "Sucesso é qualquer resposta 2xx. Outro status, erro de rede ou tempo esgotado conta como falha."),
      h("div", { class: "row2" },
        fld("Tentativas por execução", trys, { key: "retry.max_trys", help: "1 = sem nova tentativa." }),
        fld("Espera entre tentativas (segundos)", delay, { key: "retry.delay" })),
      fld("Espera", backoff, { key: "retry.backoff" }),
      fld("Avisar neste endereço quando esgotar as tentativas (opcional)", failure, { key: "on_failure_url", help: "Recebe um POST com id, attempts, last_status_code e failed_at; de um disparo com várias requisições, também failed_requests: quais falharam." })),
    h("div", { class: "actions" }, submit, h("a", { class: "btn", href: back }, "Cancelar")));

  fill($("view"),
    h("a", { class: "back", href: back }, icon("left", 14), editing ? send.id : "Disparos"),
    h("div", { class: "head" },
      h("div", null, h("h2", null, editing ? "Editar disparo" : "Novo disparo"), !editing && h("p", { class: "lead" }, "Preencha os campos, ou importe o JSON de um disparo: o arquivo de “Exportar schema” ou o corpo de um POST /sends.")),
      !editing && h("div", { class: "actions" }, picker, h("button", { class: "btn", type: "button", onclick: () => picker.click() }, "Importar JSON"))),
    form);
  (editing ? requests.first().url : id).focus();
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
  const actions = h("div", { class: "actions" },
    (send.status === "agendado" || send.status === "executando") && h("button", { class: "btn w", type: "button", onclick: () => act("pause", "Disparo pausado.") }, "Pausar"),
    send.status === "pausado" && h("button", { class: "btn primary w", type: "button", onclick: () => act("resume", "Disparo retomado.") }, "Retomar"),
    waiting && h("a", { class: "btn w", href: `#/s/${encodeURIComponent(id)}/editar` }, icon("edit"), "Editar"),
    h("button", { class: "btn", type: "button", title: "Baixar a definição deste disparo em JSON", onclick: () => exportSchema(id) }, "Exportar schema"),
    h("button", { class: "btn danger w", type: "button", onclick: () =>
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
  const condition = send.condition;
  const masks = (headers) => (Object.keys(headers).length === 0 ? "Nenhum" : Object.keys(headers).map((name) => h("div", { class: "mono" }, `${name}: ${MASK}`)));
  /** One request of the send: where it goes and what it carries. */
  const request = (one, title = null) => [
    title && h("p", { class: "sub" }, title),
    h("dl", { class: "kv" }, item("Destino", pill(one.method, "code"), " ", one.url), item("Headers", masks(one.headers))),
    one.body !== null && [h("p", { class: "sub" }, title ? `Corpo da ${title.toLowerCase()}` : "Corpo"), h("pre", { class: "code" }, one.body)]];

  fill(root, back,
    h("div", { class: "head" }, h("div", null, h("h2", { class: "mono" }, send.id), h("p", { class: "lead" }, statePill(send.status), ` Cadastrado por ${send.created_by} em ${when(send.created_at)}.`), send.comment && h("p", { class: "lead" }, send.comment)), actions),
    h("div", { class: "split" },
      h("section", { class: "panel" },
        h("h3", null, send.requests ? `${send.requests.length} requisições, feitas ao mesmo tempo` : "Requisição"),
        send.requests ? send.requests.map((one, index) => request(one, `Requisição ${index + 1}`)) : request(send),
        send.requests && h("p", { class: "sub" }, "De todas"),
        h("dl", { class: "kv" },
          item("Tempo limite", `${send.timeout} s`),
          item("Se falhar", send.requests && send.retry.max_trys > 1 ? `${retry}; só as requisições que falharam são refeitas` : retry),
          item("Aviso de falha", send.on_failure_url ?? "Nenhum")),
        condition && [
          h("h3", null, "Condição"),
          h("dl", { class: "kv" },
            item("Consulta", pill(condition.method, "code"), " ", condition.url),
            item("Resposta", expected(condition)),
            Object.keys(condition.headers).length > 0 && item("Headers", masks(condition.headers))),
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
  drawHistory(id, [null], send.requests);
}

/** `requests` is the list of a send with several requests, to say which one each attempt was of; null when it has one. */
async function drawHistory(id, trail, requests) {
  const params = new URLSearchParams({ limit: String(PAGE) });
  if (trail.at(-1)) params.set("cursor", trail.at(-1));
  const result = await call("GET", path(id, `/executions?${params}`));
  const root = $("history");
  if (!root) return;
  if (!result.ok) return fill(root, blank("Não foi possível carregar o histórico.", problem(result)));
  const { executions, next_cursor: next } = result.data;
  if (executions.length === 0 && trail.length === 1) return fill(root, blank("Nenhuma execução ainda.", "As tentativas aparecem aqui assim que o disparo for feito."));

  // The history may be of when the send had several requests, or others: an attempt names its request by its place.
  const several = Boolean(requests) || executions.some((row) => row.request > 0);
  const which = (row) => (row.skipped ? "–" : [`Requisição ${row.request + 1}`, requests?.[row.request] && h("span", { class: "sub2" }, requests[row.request].url)]);
  const rows = executions.flatMap((row) => {
    const ok = row.status_code !== null && row.status_code >= 200 && row.status_code <= 299;
    const detail = h("tr", { class: "more", hidden: true }, h("td", { colSpan: several ? 7 : 6 },
      row.condition && h("p", { class: "note" }, h("b", null, "Condição: "), row.condition, row.condition_status_code !== null && ` (status ${row.condition_status_code})`),
      row.skipped && h("p", { class: "note" }, "A requisição ao destino não foi feita."),
      row.error && h("p", { class: "note" }, h("b", null, "Erro: "), row.error),
      row.response_body ? h("pre", { class: "code" }, row.response_body) : !row.error && !row.skipped && h("p", { class: "note" }, "A resposta veio sem corpo."),
      h("p", { class: "help" }, `Previsto para ${when(row.scheduled_at)}.`)));
    const line = h("tr", { class: "click", tabIndex: 0, onclick: () => (detail.hidden = !detail.hidden), onkeydown: (event) => event.key === "Enter" && (detail.hidden = !detail.hidden) },
      h("td", null, when(row.started_at)),
      h("td", { class: "mono" }, String(row.run)),
      h("td", { class: "mono" }, row.skipped ? "–" : String(row.attempt)),
      several && h("td", null, which(row)),
      h("td", null, row.skipped ? pill("Não disparou", "warn") : ok ? pill("Sucesso", "ok") : pill("Falha", "bad")),
      h("td", null, row.skipped ? (row.condition ?? "–") : row.status_code === null ? (row.error ?? "–") : statusCode(row.status_code)),
      h("td", { class: "mono" }, `${row.duration_ms} ms`));
    return [line, detail];
  });
  fill(root,
    table(["Início", "Execução", "Tentativa", several && "Requisição", "Resultado", "Status", "Duração"].filter(Boolean), rows),
    (trail.length > 1 || next) && h("div", { class: "pager" },
      h("button", { class: "btn", type: "button", disabled: trail.length < 2, onclick: () => drawHistory(id, trail.slice(0, -1), requests) }, icon("left"), "Mais recentes"),
      h("button", { class: "btn", type: "button", disabled: !next, onclick: () => drawHistory(id, [...trail, next], requests) }, "Mais antigas", icon("right"))));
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
