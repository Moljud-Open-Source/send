import type { Fields } from "./http.ts";

// The contract of a send: what `POST /sends` and `PATCH /sends/:id` accept.
// The form in the panel shows the messages written here, under each field.

export type Unit = "minutes" | "hours" | "days" | "weeks";
export type Recurrence = { every: number; unit: Unit; end_time: number | null; max_runs: number | null };
export type Retry = { max_trys: number; delay: number; backoff: "fixed" | "exponential" };

/** A send as registered. Times are Unix seconds, as in the API. */
export type Spec = {
  url: string;
  method: Method;
  headers: Record<string, string>;
  body: string | null;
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
 * A request made before each run, and what its answer must be for the send to go out.
 * The rule is either one, written in the condition itself (`when` and its fields), or
 * several in `rules`, with `when` saying how many must be met: `all` or `any`.
 */
export type Condition = Rule & {
  url: string;
  method: Method;
  headers: Record<string, string>;
  body: string | null;
  when: When;
  /** Only with `when` "all" or "any": the rules to combine. Null or absent (stored before it existed): the rule is the condition's own fields. */
  rules?: Rule[] | null;
};

/**
 * One thing asked of the answer:
 * - `change`: a 2xx answer different from the last one that counted (the first one only sets what to compare with);
 * - `status`: the status compares with `status` the way `match` says (null: is it);
 * - `body`: the body of a 2xx answer compares with `expect` the way `match` says;
 * - `error`: there was no answer at all (network error, timeout).
 *
 * `path` narrows `change` and `body` to one field of a JSON answer ("data.status",
 * "items.0.name"), so what else the answer carries does not matter.
 */
export type Rule = {
  when: When;
  /** Only with `when` "status". */
  status: number | null;
  /** Only with `when` "body", and not with the matches `exists` and `not_exists`. */
  expect: string | null;
  /** With `when` "body" (default `equals`) or "status" (null: `equals`). */
  match: Match | null;
  /** Only with `when` "change" or "body": the field of the JSON answer to look at. Null or absent (stored before it existed): the whole body. */
  path?: string | null;
};
export const MATCHES = ["equals", "not_equals", "contains", "not_contains", "starts_with", "ends_with", "greater", "greater_or_equal", "less", "less_or_equal", "exists", "not_exists"] as const;
export type Match = (typeof MATCHES)[number];
/** The matches that compare numbers. They are also the ones a `status` rule takes, with `equals` and `not_equals`. */
export const NUMERIC: readonly Match[] = ["greater", "greater_or_equal", "less", "less_or_equal"];
const STATUS_MATCHES: readonly Match[] = ["equals", "not_equals", ...NUMERIC];
/** What one rule may be, and the two ways of combining several. */
export const RULE_WHENS = ["change", "status", "body", "error"] as const;
export const WHENS = [...RULE_WHENS, "all", "any"] as const;
export type When = (typeof WHENS)[number];
export const MAX_RULES = 10;

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type Method = (typeof METHODS)[number];
export const UNITS: Unit[] = ["minutes", "hours", "days", "weeks"];

export const ID = /^[a-z0-9_-]{1,128}$/;
export const MAX_BODY = 64 * 1024;
export const MAX_TIMEOUT = 300;
export const MAX_TRYS = 20;
export const MAX_COMMENT = 500;
const MAX_DELAY = 24 * 60 * 60;
const MAX_HEADERS = 50;
const MAX_HEADERS_BYTES = 16 * 1024;
const MAX_TIME = 4_102_444_800; // the year 2100: anything later is a mistake (milliseconds, probably)
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
/** Set by Edge Send itself on every delivery, or by the platform: a send cannot choose them. */
const RESERVED = /^(x-edge-send-.*|host|content-length|connection|transfer-encoding)$/i;
const FIELDS = ["id", "url", "method", "headers", "body", "time", "recurrence", "timeout", "retry", "on_failure_url", "comment", "condition"];
const RULE_FIELDS = ["when", "status", "expect", "match", "path"];
const CONDITION_FIELDS = ["url", "method", "headers", "body", ...RULE_FIELDS, "rules"];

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

function checkHeaders(value: unknown, fields: Fields, key = "headers"): Record<string, string> {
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

/**
 * One rule, read from `value`: the condition itself, or an entry of its `rules`.
 * `at` is where its fields are, for the messages ("condition." or "condition.rules.0.").
 * Each kind of rule has its own fields; one that belongs to another kind is a mistake, not something to ignore.
 */
function checkRule(value: Record<string, unknown>, fields: Fields, at: string, whens: readonly string[]): Rule {
  const when = value.when;
  if (!whens.includes(when as string)) fields[`${at}when`] = `Use ${whens.join(", ")}.`;
  const given = (key: string) => value[key] !== undefined && value[key] !== null && !(key === "path" && value[key] === "");
  const only = (key: string, where: string) => {
    if (given(key)) fields[`${at}${key}`] = when === "all" || when === "any" ? "Com when = all ou any, fica dentro de cada regra de rules." : `Só se usa com when = ${where}.`;
  };

  let status: number | null = null;
  let expect: string | null = null;
  let match: Match | null = null;
  let path: string | null = null;
  if (when === "change" || when === "body") {
    path = given("path") ? (value.path as string) : null;
    if (path !== null && (typeof path !== "string" || path.length > 200 || path.split(".").some((part) => part.trim() === ""))) {
      fields[`${at}path`] = "Informe o caminho do campo no JSON, com as partes separadas por ponto, como data.status ou items.0.name.";
    }
  } else only("path", "change ou body");

  if (when === "status") {
    status = (value.status ?? 200) as number;
    if (!whole(status, 100, 599)) fields[`${at}status`] = "Informe um status HTTP, de 100 a 599.";
    match = (value.match ?? null) as Match | null;
    if (match !== null && !STATUS_MATCHES.includes(match)) fields[`${at}match`] = `Com when = status, use ${STATUS_MATCHES.join(", ")}.`;
  } else only("status", "status");

  if (when === "body") {
    match = (value.match ?? "equals") as Match;
    if (!(MATCHES as readonly unknown[]).includes(match)) fields[`${at}match`] = `Use ${MATCHES.join(", ")}.`;
    if (match === "exists" || match === "not_exists") {
      if (given("expect")) fields[`${at}expect`] = "Com exists ou not_exists não há texto esperado.";
      if (path === null) fields[`${at}path`] = "Com exists ou not_exists, informe o campo do JSON.";
    } else {
      expect = value.expect as string;
      if (typeof expect !== "string" || expect.trim() === "") fields[`${at}expect`] = "Informe o texto esperado na resposta.";
      else if (bytes(expect) > MAX_BODY) fields[`${at}expect`] = "O texto esperado passa de 64 KB.";
      else if (NUMERIC.includes(match) && !Number.isFinite(Number(expect))) fields[`${at}expect`] = "Para comparar números (greater, less e os dois _or_equal), informe um número.";
    }
  } else {
    only("expect", "body");
    if (when !== "status") only("match", "body ou status");
  }
  return { when: when as When, status, expect, match, path };
}

function checkCondition(value: unknown, fields: Fields): Condition | null {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) {
    fields.condition = "Deve ser um objeto como {\"url\": \"https://…\", \"when\": \"change\"}.";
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

  const rule = checkRule(value, fields, "condition.", WHENS);

  let rules: Rule[] | null = null;
  const listed = value.rules ?? null;
  if (rule.when !== "all" && rule.when !== "any") {
    if (listed !== null) fields["condition.rules"] = "Só se usa com when = all ou any.";
  } else if (!Array.isArray(listed) || listed.length < 1 || listed.length > MAX_RULES) {
    fields["condition.rules"] = `Informe de 1 a ${MAX_RULES} regras, como [{"when": "status"}, {"when": "body", "path": "state", "expect": "done"}].`;
  } else {
    rules = listed.map((entry: unknown, index) => {
      const at = `condition.rules.${index}.`;
      if (!isObject(entry)) {
        fields[`condition.rules.${index}`] = "Deve ser um objeto como {\"when\": \"status\", \"status\": 200}.";
        return rule;
      }
      for (const key of Object.keys(entry)) if (!RULE_FIELDS.includes(key)) fields[`${at}${key}`] = "Campo desconhecido.";
      return checkRule(entry, fields, at, RULE_WHENS);
    });
  }

  return { url: url as string, method: method as Method, headers, body: body === "" ? null : (body as string | null), ...rule, rules };
}

/**
 * Checks everything but the `id`. Returns the send with the defaults filled
 * in, or the message for each field that is wrong.
 */
export function checkSpec(input: Record<string, unknown>): { spec: Spec } | { fields: Fields } {
  const fields: Fields = {};
  for (const key of Object.keys(input)) if (!FIELDS.includes(key)) fields[key] = "Campo desconhecido.";

  const url = publicHttps(input.url);
  if (input.url === undefined || input.url === null || input.url === "") fields.url = "Informe o endereço de destino.";
  else if (!url) fields.url = BAD_URL;

  const method = typeof input.method === "string" ? input.method.toUpperCase() : (input.method ?? "POST");
  if (!(METHODS as readonly unknown[]).includes(method)) fields.method = `Use ${METHODS.join(", ")}.`;

  const headers = checkHeaders(input.headers, fields);

  const body = input.body ?? null;
  if (body !== null && typeof body !== "string") fields.body = "Deve ser um texto. Para enviar JSON, mande o JSON já como texto.";
  else if (body !== null && bytes(body) > MAX_BODY) fields.body = "O corpo passa de 64 KB.";
  else if (body !== null && body !== "" && method === "GET") fields.body = "Uma requisição GET não leva corpo.";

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

  if (Object.keys(fields).length > 0) return { fields };
  return {
    spec: {
      url: url as string,
      method: method as Method,
      headers,
      body: body === "" ? null : (body as string | null),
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
