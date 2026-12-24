import type { Fields } from "./http.ts";

// The contract of a send: what `POST /sends` and `PATCH /sends/:id` accept.
// The form in the panel shows the messages written here, under each field.

export type Unit = "minutes" | "hours" | "days" | "weeks";
export type Recurrence = { every: number; unit: Unit; end_time: number | null; max_runs: number | null };
export type Retry = { max_trys: number; delay: number; backoff: "fixed" | "exponential" };

/** One request to a destination. */
export type Target = { url: string; method: Method; headers: Record<string, string>; body: string | null };

/**
 * A send as registered. Times are Unix seconds, as in the API. `url`, `method`, `headers`
 * and `body` are its request, or the first of them when it has several (`more`).
 */
export type Spec = {
  url: string;
  method: Method;
  headers: Record<string, string>;
  body: string | null;
  /** The requests after the first: every run makes them all, at the same time. Null: the send has one request. Absent in sends stored before it existed. */
  more?: Target[] | null;
  /** When the first run happens. Null: as soon as it was registered. */
  time: number | null;
  recurrence: Recurrence | null;
  timeout: number;
  retry: Retry;
  on_failure_url: string | null;
  /** What this send is, in the words of who registered it. Empty when nobody wrote one. */
  comment: string;
  /** Asked before each run: the send only goes out when it is met. Null: always goes out. Absent in sends stored before it existed. */
  condition?: Condition | null;
};

/**
 * A request made before each run, and the answer expected of it. The send goes out
 * when the answer is the expected one (`on` "match") or when it is not, which
 * includes no answer at all (`on` "mismatch": the send is the alert).
 */
export type Condition = {
  url: string;
  method: Method;
  headers: Record<string, string>;
  body: string | null;
  on: "match" | "mismatch";
  expect: Expect;
};

/**
 * The expected answer, part by part. Every part given must hold:
 * - `status`: the status is in this range (null: any status);
 * - `headers`: each comparison holds for the header it names;
 * - `body`: each comparison holds for the whole body, or for the `field` of a JSON
 *   body it names ("data.status", "items.0.name").
 */
export type Expect = {
  status: { min: number; max: number } | null;
  headers: (Compare & { name: string })[];
  body: (Compare & { field: string | null })[];
};

/** How a header or the body compares, and with what. `value` is null with `present`, `absent` and `changed`, which compare with nothing. */
export type Compare = { is: Is; value: string | null };
export const IS = ["equal", "not_equal", "contains", "not_contains", "starts_with", "ends_with", "above", "at_least", "below", "at_most", "present", "absent", "changed"] as const;
export type Is = (typeof IS)[number];
/** These compare numbers. */
export const NUMERIC: readonly Is[] = ["above", "at_least", "below", "at_most"];
/** These take no `value`. */
export const ALONE: readonly Is[] = ["present", "absent", "changed"];
export const MAX_COMPARES = 10;
const MAX_VALUE = 8 * 1024;

/**
 * A piece of the answer, as the delivery names it in `{{condition.…}}`: `status`, `body`,
 * `body.` and the path of a field, `header.` and a name.
 */
export type Piece = { kind: "status" | "body" } | { kind: "field" | "header"; name: string };

/** Whether `path` is the path of a field in a JSON: parts separated by dots, none empty. */
const isPath = (path: unknown): path is string => typeof path === "string" && path.length <= 200 && !path.split(".").some((part) => part.trim() === "");

/** The piece `what` names, or null when it names none. */
export function pieceOf(what: unknown): Piece | null {
  if (typeof what !== "string") return null;
  if (what === "status" || what === "body") return { kind: what };
  if (what.startsWith("body.")) return isPath(what.slice(5)) ? { kind: "field", name: what.slice(5) } : null;
  if (what.startsWith("header.")) return HEADER_NAME.test(what.slice(7)) ? { kind: "header", name: what.slice(7).toLowerCase() } : null;
  return null;
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type Method = (typeof METHODS)[number];
export const UNITS: Unit[] = ["minutes", "hours", "days", "weeks"];

export const ID = /^[a-z0-9_-]{1,128}$/;
export const MAX_BODY = 64 * 1024;
export const MAX_TIMEOUT = 300;
export const MAX_TRYS = 20;
export const MAX_COMMENT = 500;
/** How many requests one send may make in a run. With the condition and the failure notice, it stays under the 50 outbound calls a request may make on Cloudflare's free plan. */
export const MAX_REQUESTS = 20;
const MAX_DELAY = 24 * 60 * 60;
const MAX_HEADERS = 50;
const MAX_HEADERS_BYTES = 16 * 1024;
const MAX_TIME = 4_102_444_800; // the year 2100: anything later is a mistake (milliseconds, probably)
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
/** Set by Edge Send itself on every delivery, or by the platform: a send cannot choose them. */
const RESERVED = /^(x-edge-send-.*|host|content-length|connection|transfer-encoding)$/i;
const FIELDS = ["id", "url", "method", "headers", "body", "requests", "time", "recurrence", "timeout", "retry", "on_failure_url", "comment", "condition"];
/** What says where a request goes and what it carries: the fields of a send with one request, and of each entry of `requests`. */
export const TARGET_FIELDS = ["url", "method", "headers", "body"] as const;
const CONDITION_FIELDS = ["url", "method", "headers", "body", "on", "expect"];

/** What the API shows in place of every header value. Sent back in a `PATCH`, it means "keep the stored value". */
export const MASK = "********";

const bytes = (text: string): number => new TextEncoder().encode(text).length;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const whole = (value: unknown, min: number, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

/**
 * The address, tidied up, if it is `https://` on a public host. Otherwise null.
 * Refused: other schemes, a user or password in the address, `localhost`, names
 * that only exist inside a network, and private, loopback or link-local IPs.
 */
export function publicHttps(text: unknown): string | null {
  if (typeof text !== "string" || text.length > 2048 || !URL.canParse(text)) return null;
  const url = new URL(text);
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) return /^\[[23]/.test(host) ? url.href : null; // IPv6: only global addresses (2000::/3)
  const ip = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    const closed =
      a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
    return closed ? null : url.href;
  }
  if (!host.includes(".") || /(^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(host)) return null;
  return url.href;
}

const BAD_URL = "Use um endereço https:// público (sem usuário e senha, e nada de localhost ou IP de rede interna).";

function checkHeaders(value: unknown, fields: Fields, key: string): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (!isObject(value)) {
    fields[key] = "Deve ser um objeto de texto para texto, como {\"Authorization\": \"Bearer …\"}.";
    return {};
  }
  const headers: Record<string, string> = {};
  const seen = new Set<string>();
  let size = 0;
  for (const [name, text] of Object.entries(value)) {
    if (!HEADER_NAME.test(name)) fields[key] = `"${name.slice(0, 40)}" não é um nome de header válido.`;
    else if (RESERVED.test(name)) fields[key] = `O header "${name}" é definido pelo Edge Send e não pode ser cadastrado.`;
    else if (seen.has(name.toLowerCase())) fields[key] = `O header "${name}" aparece mais de uma vez.`;
    else if (typeof text !== "string" || /[\r\n\0]/.test(text)) fields[key] = `O valor do header "${name}" deve ser um texto de uma linha.`;
    else {
      headers[name] = text;
      size += bytes(name) + bytes(text);
    }
    seen.add(name.toLowerCase());
  }
  if (Object.keys(value).length > MAX_HEADERS) fields[key] = `No máximo ${MAX_HEADERS} headers.`;
  else if (size > MAX_HEADERS_BYTES) fields[key] = "Os headers somam mais de 16 KB.";
  return headers;
}

function checkRecurrence(value: unknown, fields: Fields): Recurrence | null {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) {
    fields.recurrence = "Deve ser um objeto como {\"every\": 2, \"unit\": \"hours\"}.";
    return null;
  }
  for (const key of Object.keys(value)) {
    if (!["every", "unit", "end_time", "max_runs"].includes(key)) fields[`recurrence.${key}`] = "Campo desconhecido.";
  }
  const { every, unit } = value;
  const end = value.end_time ?? null;
  const runs = value.max_runs ?? null;
  if (!whole(every, 1, 100_000)) fields["recurrence.every"] = "Informe um número inteiro a partir de 1.";
  if (typeof unit !== "string" || !(UNITS as string[]).includes(unit)) fields["recurrence.unit"] = "Use minutes, hours, days ou weeks.";
  if (end !== null && !whole(end, 1, MAX_TIME)) fields["recurrence.end_time"] = "Informe a data em Unix, em segundos.";
  if (runs !== null && !whole(runs, 1, 1_000_000_000)) fields["recurrence.max_runs"] = "Informe um número inteiro a partir de 1.";
  return { every: every as number, unit: unit as Unit, end_time: end as number | null, max_runs: runs as number | null };
}

function checkRetry(value: unknown, fields: Fields): Retry {
  const retry: Retry = { max_trys: 1, delay: 30, backoff: "fixed" };
  if (value === undefined || value === null) return retry;
  if (!isObject(value)) {
    fields.retry = "Deve ser um objeto como {\"max_trys\": 3, \"delay\": 30, \"backoff\": \"exponential\"}.";
    return retry;
  }
  for (const key of Object.keys(value)) {
    if (!["max_trys", "delay", "backoff"].includes(key)) fields[`retry.${key}`] = "Campo desconhecido.";
  }
  const trys = value.max_trys ?? retry.max_trys;
  const delay = value.delay ?? retry.delay;
  const backoff = value.backoff ?? retry.backoff;
  if (!whole(trys, 1, MAX_TRYS)) fields["retry.max_trys"] = `Informe um número inteiro de 1 a ${MAX_TRYS}.`;
  if (!whole(delay, 1, MAX_DELAY)) fields["retry.delay"] = "Informe os segundos, de 1 a 86400 (um dia).";
  if (backoff !== "fixed" && backoff !== "exponential") fields["retry.backoff"] = "Use fixed ou exponential.";
  return { max_trys: trys as number, delay: delay as number, backoff: backoff as Retry["backoff"] };
}

/** `is` and `value` of one comparison. `at` is where it is, for the messages ("condition.expect.body.0."). */
function checkCompare(entry: Record<string, unknown>, fields: Fields, at: string, alarm: boolean): Compare {
  const is = entry.is as Is;
  if (!(IS as readonly unknown[]).includes(is)) fields[`${at}is`] = `Use ${IS.join(", ")}.`;
  // "It is not what it was" is true of the very first answer: an alert would go out for nothing.
  else if (is === "changed" && alarm) fields[`${at}is`] = "Com on = mismatch não se usa changed.";

  // A number is welcome where a number is meant: {"is": "above", "value": 10}.
  const given = entry.value ?? null;
  const value = typeof given === "number" && Number.isFinite(given) ? String(given) : given;
  if (ALONE.includes(is)) {
    if (value !== null && value !== "") fields[`${at}value`] = "Com present, absent e changed não há valor.";
    return { is, value: null };
  }
  if (typeof value !== "string" || value.trim() === "") fields[`${at}value`] = "Informe o valor a comparar.";
  else if (bytes(value) > MAX_VALUE) fields[`${at}value`] = "O valor passa de 8 KB.";
  else if (NUMERIC.includes(is) && !Number.isFinite(Number(value))) fields[`${at}value`] = "Com above, at_least, below e at_most, informe um número.";
  return { is, value: value as string };
}

/** A list of comparisons of the expected answer: `key` is what each one names ("name" of a header, "field" of the body). */
function checkCompares<Key extends string, Named>(value: unknown, fields: Fields, at: string, key: Key, named: (given: unknown) => Named | undefined, alarm: boolean): (Compare & Record<Key, Named>)[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_COMPARES) {
    fields[at] = `Deve ser uma lista de até ${MAX_COMPARES} comparações, como [{"${key}": "…", "is": "equal", "value": "…"}].`;
    return [];
  }
  return value.flatMap((entry: unknown, index) => {
    const here = `${at}.${index}`;
    if (!isObject(entry)) {
      fields[here] = `Deve ser um objeto como {"${key}": "…", "is": "equal", "value": "…"}.`;
      return [];
    }
    for (const name of Object.keys(entry)) if (![key, "is", "value"].includes(name)) fields[`${here}.${name}`] = "Campo desconhecido.";
    const what = named(entry[key]);
    if (what === undefined) fields[`${here}.${key}`] = key === "name" ? "Informe o nome do header, como etag." : "Informe o caminho do campo no JSON, com as partes separadas por ponto, como data.status ou items.0.name.";
    return [{ ...checkCompare(entry, fields, `${here}.`, alarm), [key]: what } as Compare & Record<Key, Named>];
  });
}

function checkExpect(value: unknown, fields: Fields, alarm: boolean): Expect {
  const expect: Expect = { status: null, headers: [], body: [] };
  if (!isObject(value)) {
    fields["condition.expect"] = "Informe a resposta esperada, como {\"status\": {\"min\": 200, \"max\": 299}, \"body\": [{\"field\": \"state\", \"is\": \"equal\", \"value\": \"done\"}]}.";
    return expect;
  }
  for (const key of Object.keys(value)) if (!["status", "headers", "body"].includes(key)) fields[`condition.expect.${key}`] = "Campo desconhecido.";

  // One status is a range of one: 200 is {"min": 200, "max": 200}.
  const status = value.status ?? null;
  const range = isObject(status) ? status : { min: status, max: status };
  if (status !== null) {
    if (!whole(range.min, 100, 599) || !whole(range.max, 100, 599) || range.min > range.max || Object.keys(range).length !== 2) {
      fields["condition.expect.status"] = "Informe um status de 100 a 599, ou uma faixa como {\"min\": 200, \"max\": 299}.";
    } else expect.status = { min: range.min, max: range.max };
  }
  // A header's name is stored in small letters, which is how it is read.
  expect.headers = checkCompares(value.headers, fields, "condition.expect.headers", "name", (name) => (typeof name === "string" && HEADER_NAME.test(name) ? name.toLowerCase() : undefined), alarm);
  expect.body = checkCompares(value.body, fields, "condition.expect.body", "field", (field) => (field === undefined || field === null || field === "" ? null : isPath(field) ? field : undefined), alarm);
  if (status === null && Array.isArray(value.headers ?? []) && Array.isArray(value.body ?? []) && expect.headers.length + expect.body.length === 0) {
    fields["condition.expect"] = "Informe o que se espera da resposta: o status, algum header ou o corpo.";
  }
  return expect;
}

function checkCondition(value: unknown, fields: Fields): Condition | null {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) {
    fields.condition = "Deve ser um objeto como {\"url\": \"https://…\", \"expect\": {\"status\": 200}}.";
    return null;
  }
  for (const key of Object.keys(value)) if (!CONDITION_FIELDS.includes(key)) fields[`condition.${key}`] = "Campo desconhecido.";

  const url = publicHttps(value.url);
  if (value.url === undefined || value.url === null || value.url === "") fields["condition.url"] = "Informe o endereço a consultar.";
  else if (!url) fields["condition.url"] = BAD_URL;

  const method = typeof value.method === "string" ? value.method.toUpperCase() : (value.method ?? "GET");
  if (!(METHODS as readonly unknown[]).includes(method)) fields["condition.method"] = `Use ${METHODS.join(", ")}.`;

  const headers = checkHeaders(value.headers, fields, "condition.headers");

  const body = value.body ?? null;
  if (body !== null && typeof body !== "string") fields["condition.body"] = "Deve ser um texto.";
  else if (body !== null && bytes(body) > MAX_BODY) fields["condition.body"] = "O corpo passa de 64 KB.";
  else if (body !== null && body !== "" && method === "GET") fields["condition.body"] = "Uma requisição GET não leva corpo.";

  const on = value.on ?? "match";
  if (on !== "match" && on !== "mismatch") fields["condition.on"] = "Use match (a resposta é a esperada) ou mismatch (não é, ou não veio).";

  const expect = checkExpect(value.expect, fields, on === "mismatch");
  return { url: url as string, method: method as Method, headers, body: body === "" ? null : (body as string | null), on: on as Condition["on"], expect };
}

/** The requests of a send, in order: the first, and the ones after it. */
export const targets = (spec: Spec): Target[] => [{ url: spec.url, method: spec.method, headers: spec.headers, body: spec.body }, ...(spec.more ?? [])];

/** One request: of the send itself (`at` is "") or of its list (`at` is "requests.0." and so on). */
function checkTarget(input: Record<string, unknown>, fields: Fields, at: string): Target {
  const url = publicHttps(input.url);
  if (input.url === undefined || input.url === null || input.url === "") fields[`${at}url`] = "Informe o endereço de destino.";
  else if (!url) fields[`${at}url`] = BAD_URL;

  const method = typeof input.method === "string" ? input.method.toUpperCase() : (input.method ?? "POST");
  if (!(METHODS as readonly unknown[]).includes(method)) fields[`${at}method`] = `Use ${METHODS.join(", ")}.`;

  const headers = checkHeaders(input.headers, fields, `${at}headers`);

  const body = input.body ?? null;
  if (body !== null && typeof body !== "string") fields[`${at}body`] = "Deve ser um texto. Para enviar JSON, mande o JSON já como texto.";
  else if (body !== null && bytes(body) > MAX_BODY) fields[`${at}body`] = "O corpo passa de 64 KB.";
  else if (body !== null && body !== "" && method === "GET") fields[`${at}body`] = "Uma requisição GET não leva corpo.";

  return { url: url as string, method: method as Method, headers, body: body === "" ? null : (body as string | null) };
}

/**
 * The requests of a send: the one written in the send itself (`url`, `method`, `headers`, `body`),
 * or the list in `requests`, never both.
 */
function checkTargets(input: Record<string, unknown>, fields: Fields): Target[] {
  const listed = input.requests ?? null;
  if (listed === null) return [checkTarget(input, fields, "")];
  for (const key of TARGET_FIELDS) {
    if (input[key] !== undefined && input[key] !== null) fields[key] = "Com requests, este campo vai em cada requisição da lista, não no disparo.";
  }
  if (!Array.isArray(listed) || listed.length < 1 || listed.length > MAX_REQUESTS) {
    fields.requests = `Deve ser uma lista de 1 a ${MAX_REQUESTS} requisições, como [{"url": "https://…", "method": "POST"}].`;
    return [];
  }
  const all = listed.flatMap((entry: unknown, index) => {
    if (!isObject(entry)) {
      fields[`requests.${index}`] = "Deve ser um objeto como {\"url\": \"https://…\", \"method\": \"POST\"}.";
      return [];
    }
    for (const key of Object.keys(entry)) if (!(TARGET_FIELDS as readonly string[]).includes(key)) fields[`requests.${index}.${key}`] = "Campo desconhecido.";
    return [checkTarget(entry, fields, `requests.${index}.`)];
  });
  // Together they fit where one body fits: the send is stored, and read by the API, as one piece.
  if (all.reduce((size, one) => size + (typeof one.body === "string" ? bytes(one.body) : 0), 0) > MAX_BODY) fields.requests = "Os corpos das requisições somam mais de 64 KB.";
  return all;
}

/**
 * Checks everything but the `id`. Returns the send with the defaults filled
 * in, or the message for each field that is wrong.
 */
export function checkSpec(input: Record<string, unknown>): { spec: Spec } | { fields: Fields } {
  const fields: Fields = {};
  for (const key of Object.keys(input)) if (!FIELDS.includes(key)) fields[key] = "Campo desconhecido.";

  const all = checkTargets(input, fields);

  const time = input.time ?? null;
  if (time !== null && !whole(time, 1, MAX_TIME)) fields.time = "Informe a data em Unix, em segundos (UTC).";

  const recurrence = checkRecurrence(input.recurrence, fields);
  if (recurrence?.end_time && typeof time === "number" && recurrence.end_time < time) fields["recurrence.end_time"] = "O fim é anterior ao primeiro disparo.";

  const timeout = input.timeout ?? 30;
  if (!whole(timeout, 1, MAX_TIMEOUT)) fields.timeout = `Informe os segundos, de 1 a ${MAX_TIMEOUT}.`;

  const retry = checkRetry(input.retry, fields);

  const failure = input.on_failure_url ?? null;
  const failureUrl = failure === null || failure === "" ? null : publicHttps(failure);
  if (failure !== null && failure !== "" && !failureUrl) fields.on_failure_url = BAD_URL;

  const comment = typeof input.comment === "string" ? input.comment.trim() : (input.comment ?? "");
  if (typeof comment !== "string") fields.comment = "Deve ser um texto.";
  else if (comment.length > MAX_COMMENT) fields.comment = `O comentário passa de ${MAX_COMMENT} caracteres.`;

  const condition = checkCondition(input.condition, fields);

  const [first, ...more] = all;
  if (Object.keys(fields).length > 0 || !first) return { fields };
  return {
    spec: {
      ...first,
      more: more.length > 0 ? more : null,
      time: time as number | null,
      recurrence,
      timeout: timeout as number,
      retry,
      on_failure_url: failureUrl,
      comment: comment as string,
      condition,
    },
  };
}
