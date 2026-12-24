# API

How to register sends and credentials from a service. The panel calls these same routes.

Every route needs `Authorization: Bearer cht_…`, a personal API token of [Chancela](https://github.com/Moljud-Open-Source/Chancela). Reading needs `readAll`; everything else needs `writeAll` (see [who may do what](../README.md#who-may-do-what-administrators-of-chancela-readall-and-writeall)).

## Tokens for services

Edge Send neither creates nor stores API tokens. For a service, create in Chancela an account of its own with `writeAll` in this app, sign in with that account and create the token in its profile (`/me`), choosing this app. A token lasts up to 365 days: remember to renew it.

## A send

```bash
curl -X POST https://YOUR-EDGE-SEND/sends \
  -H "Authorization: Bearer $EDGE_SEND_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "id": "message-order-3",
    "url": "https://app.example.com/send/",
    "method": "POST",
    "headers": { "Authorization": "Bearer token-of-the-destination" },
    "body": "{\"message\":\"your order has moved\"}",
    "time": 1798761600,
    "recurrence": { "every": 2, "unit": "hours" },
    "timeout": 30,
    "retry": { "max_trys": 3, "delay": 30, "backoff": "exponential" },
    "on_failure_url": "https://app.example.com/failures/",
    "comment": "Tells the customer of order 3 about each change"
  }'
```

| Field | Required | Rule |
|---|---|---|
| `id` | yes | Unique; a repeated one answers **409**. Characters `a-z 0-9 - _`, up to 128 |
| `url` | yes | Only `https://` on a public address. `localhost`, IPs of internal networks and addresses with a user and password are refused |
| `method` | no | `GET`, `POST`, `PUT`, `PATCH` or `DELETE`. Default `POST` |
| `headers` | no | Object, text → text. Up to 50 headers and 16 KB |
| `body` | no | Text, sent as it is. Up to 64 KB. Not with `GET` |
| `time` | no | Unix seconds (UTC): when the first run happens. Absent = at once |
| `recurrence` | no | Absent = a single run. See below |
| `timeout` | no | Seconds, from 1 to 300. Default 30 |
| `retry.max_trys` | no | Total attempts per run, from 1 to 20. Default 1 (no second attempt) |
| `retry.delay` | no | Seconds until the next attempt, up to 86400 (one day). Default 30 |
| `retry.backoff` | no | `fixed` or `exponential` (the wait doubles at each attempt). Default `fixed` |
| `on_failure_url` | no | Receives a `POST` when a run uses up its attempts |
| `comment` | no | Free text saying what this id is, up to 500 characters. Shown in the list and in the detail, and found by the search |
| `condition` | no | Another request, asked before each run: the send only goes out when its answer meets a rule. See [Condition](#condition) |

Unknown fields are refused, so a typo does not go by in silence.

### Recurrence

| Field | Required | Rule |
|---|---|---|
| `recurrence.every` | yes | Whole number, from 1 |
| `recurrence.unit` | yes | `minutes`, `hours`, `days` or `weeks` |
| `recurrence.end_time` | no | Unix seconds. After it the send becomes `concluido` |
| `recurrence.max_runs` | no | Maximum number of runs. Once reached, the send becomes `concluido` |

| I want | Register |
|---|---|
| Every 2 hours | `{"every": 2, "unit": "hours"}` |
| Every day at 9:00 (Brasília) | `time` = next day at 12:00 UTC + `{"every": 1, "unit": "days"}` |
| Every Tuesday at 9:00 (Brasília) | `time` = next Tuesday at 12:00 UTC + `{"every": 1, "unit": "weeks"}` |
| Every 30 minutes, 10 times | `{"every": 30, "unit": "minutes", "max_runs": 10}` |

- `time` is the anchor: run N happens at `time + N × interval`, with N from 0. The schedule does not drift with delays or retries.
- Each run has its own attempts. If it uses them all up, the run is recorded as failed, `on_failure_url` is called and the recurrence **goes on** at the next time.
- A retry that would fall at the time of the next run, or after it, is not made: the late run ends as failed and the next one runs on time.
- A recurring send registered with a `time` in the past starts at the next time of its grid; the earlier runs are not made. (A time missed by less than 1 minute is still made, late.) A single send with a `time` in the past goes out at once.
- Pausing removes the schedule. Resuming schedules the next future time of the grid: what was missed while paused is not recovered.

### Condition

A send with a `condition` asks another address first, and goes out only when the answer meets the rule. It is what chains sends to what happens elsewhere: call a build when a repository changes, send a message when a report is ready, start a step when the one before it answers "done", warn someone when a service stops answering. The rule can be one or [several](#several-rules).

```json
{
  "id": "build-on-push",
  "url": "https://ci.example.com/build",
  "recurrence": { "every": 5, "unit": "minutes" },
  "condition": {
    "url": "https://api.github.com/repos/OWNER/REPO/commits/main",
    "headers": { "Accept": "application/vnd.github.sha", "User-Agent": "edge-send", "Authorization": "Bearer {{GITHUB_TOKEN}}" },
    "when": "change"
  }
}
```

This one asks GitHub every 5 minutes for the last commit of `main` and calls the build each time it is another.

| Field | Required | Rule |
|---|---|---|
| `condition.url` | yes | The address to ask. Same rule as `url` |
| `condition.method` | no | Default `GET` |
| `condition.headers` | no | Same rules as `headers`. Credentials (`{{NAME}}`) work here and in the body |
| `condition.body` | no | Text, up to 64 KB. Not with `GET` |
| `condition.when` | yes | The rule: `change`, `status`, `body` or `error`, below. Or `all` / `any`, to combine [several rules](#several-rules) |
| `condition.status` | no | Only with `status`: the status to compare with, from 100 to 599. Default 200 |
| `condition.expect` | with `body` | Only with `body`: the text to compare with, up to 64 KB. Not with the matches `exists` and `not_exists` |
| `condition.match` | no | With `body` or `status`: how the answer compares. See the matches below. Default `equals` |
| `condition.path` | no | Only with `change` and `body`: the field of a JSON answer to look at, instead of the whole body. Parts separated by dots: `data.status`, `items.0.name` |
| `condition.rules` | with `all`, `any` | Only with `all` and `any`: from 1 to 10 rules |

| `when` | The rule is met when |
|---|---|
| `change` | A 2xx answer is different from the last one that counted (status and body; headers are not compared). The first answer only sets what to compare with |
| `status` | The status of the answer compares with `condition.status` the way `match` says: `equals` (default), `not_equals`, `greater`, `greater_or_equal`, `less` or `less_or_equal`. A redirect is not followed, so `301` can be waited for |
| `body` | The body of a 2xx answer compares with `expect` the way `match` says |
| `error` | There was no answer at all: a network error or a timeout. An answer with an error status is an answer: use `status` for it |

| `match` | With `body`, the rule is met when the body (or the field at `path`) |
|---|---|
| `equals`, `not_equals` | Is `expect`, or is not. Spaces and line breaks at both ends do not count |
| `contains`, `not_contains` | Has `expect` inside it, or does not |
| `starts_with`, `ends_with` | Starts or ends with `expect`. Spaces and line breaks at both ends do not count |
| `greater`, `greater_or_equal`, `less`, `less_or_equal` | Is a number above, at least, below or at most the number in `expect` |
| `exists`, `not_exists` | Needs `path`, takes no `expect`: the JSON answer has the field (whatever its value, `null` included), or does not have it |

With `path`, the rule looks at one field of a JSON answer and nothing else. `change` then ignores what else the answer carries (a date, a counter), and `body` can wait for a state or a number:

```json
{ "url": "https://api.example.com/jobs/42", "when": "body", "path": "job.state", "expect": "done" }
{ "url": "https://api.example.com/queue", "when": "body", "path": "pending", "match": "greater", "expect": "100" }
{ "url": "https://api.example.com/jobs/42", "when": "body", "path": "job.finished_at", "match": "exists" }
```

A text field is compared as it is; any other value, as its JSON (`12`, `true`, `{"a":1}`). An answer that is not JSON, or that does not have the field, is a rule not met (except, for a missing field, `not_exists`).

#### Several rules

With `when` `all` or `any`, the condition asks its address once and looks at the answer with every rule in `rules`: the send goes out when all of them are met, or when any of them is. Each rule has the fields of a single one (`when`, `status`, `expect`, `match`, `path`); a rule cannot be another group.

```json
{
  "url": "https://api.example.com/repo/main",
  "when": "all",
  "rules": [
    { "when": "change", "path": "sha" },
    { "when": "body", "path": "ci", "expect": "green" }
  ]
}
```

This one waits for a new commit **whose tests passed**. A change held back by another rule is not lost: it is still a change at the next run, so the commit that arrives while the tests run goes out when they pass. (With `change`, what is compared is the last answer the send went out for.)

```json
{ "url": "https://app.example.com/health", "when": "any", "rules": [{ "when": "error" }, { "when": "status", "status": 500, "match": "greater_or_equal" }] }
```

And this one is met when the address is down: it does not answer, or answers 500 or more. With a recurrence, the send is the alert.

The history says which rule decided: `Regra 2 de 2 não atendida: …`.

#### Handing the answer to the delivery

What the condition's address answered can go on in the send's `body` and in its headers' values. It is how one step gives its result to the next: the build receives the commit that changed, the message carries the state that was waited for.

| In the send | Becomes |
|---|---|
| `{{condition}}` | What the rule looked at: the field at `path`, or the whole body without one. With several rules, the whole body |
| `{{condition.FIELD}}` | One field of a JSON answer, by its path: `{{condition.sha}}`, `{{condition.data.items.0.name}}`. As many as needed, whatever the rules look at |
| `{{condition_status}}` | The status of the answer |

```json
{
  "id": "build-on-push",
  "url": "https://ci.example.com/build",
  "body": "{\"commit\":\"{{condition.sha}}\",\"author\":\"{{condition.author.name}}\"}",
  "recurrence": { "every": 5, "unit": "minutes" },
  "condition": { "url": "https://api.example.com/repo/main", "when": "change", "path": "sha" }
}
```

- A text field goes as it is; any other value, as its JSON. A field that cannot be read (the answer is not JSON, or does not have it) and anything asked of an address that did not answer (the `error` rule) go as nothing.
- Only the first 8192 characters of each go, and 65536 of all together. In a header, line breaks become spaces.
- The value goes in as it is, after the credentials: a `{{NAME}}` inside the answer is not swapped. Inside JSON, a value with quotes or backslashes would break the JSON.
- Retries of the run carry the same values. In a send without a condition, `{{condition}}` is sent as it is.

#### How it runs

- The condition is asked **once per run**, before the first attempt. Retries are of the delivery and do not ask again.
- A run whose condition is not met makes no request to the destination. It is kept in the history with `skipped: true` and does **not** count for `recurrence.max_runs`: `{"every": 1, "unit": "minutes", "max_runs": 1}` with a condition means "ask every minute, go out the first time it is met, then finish". Use `recurrence.end_time` to stop asking.
- A send that does not repeat asks once: if the condition is not met, it ends as `concluido` without going out. To wait for something, use a recurrence.
- A check that cannot be made (network error, timeout) meets only the `error` rule; every other rule is not met. A missing credential is a condition not met, whatever the rules. The check is not retried and `on_failure_url` is not called: the next run asks again. With `change` and `body`, an answer that is not 2xx is not evaluated either, so an address that is down for a while does not look like a change.
- With `change`, the new answer is taken as seen when the send goes out. If the delivery then uses up its attempts, that change is not delivered again.
- The check has the send's `timeout`, carries `X-Edge-Send-Id` and `X-Edge-Send-Run`, and reads up to 1 MB of the answer.
- Editing a send's condition forgets the answer seen: the next one sets what to compare with again.

### States

The API uses these values, in Portuguese:

| `status` | Meaning |
|---|---|
| `agendado` | Scheduled. A recurring send is in this state between runs |
| `executando` | Running |
| `concluido` | Finished |
| `falho` | Failed. Only a single send ends like this |
| `pausado` | Paused |

## Credentials

Instead of writing a token in every send, register it once under **Credenciais** (in the panel, or with `PUT /credentials/NAME`) and use its name between double braces in a header's value or in the body:

```json
{
  "headers": { "Authorization": "Bearer {{APP_TOKEN}}" },
  "body": "{\"key\":\"{{PARTNER_KEY}}\"}"
}
```

- The name is swapped for the value **at the moment of each delivery**. Replacing a credential's value takes effect on the next delivery of every send that uses it, without editing any.
- The send keeps only the name. The value lives in a separate database and is **never returned**, by any route, to anyone.
- Names: capital letters, digits and `_`, starting with a letter, up to 64 characters. Text that does not have this form, such as `{{name}}`, is sent as it is.
- Registering or editing a send that uses a credential that does not exist is refused (400).
- If the credential is deleted later, the attempt fails **without making the request**, and the history says which credential is missing. The retry rules apply as usual.
- The swap works in `headers` and `body`, of the send and of its [condition](#condition), not in the addresses (`url`).
- The value goes into the body as it is: inside JSON, a value with quotes or backslashes would break the JSON. Common tokens do not have those characters.

## What the destination receives

- The registered request, plus three headers: `X-Edge-Send-Id`, `X-Edge-Send-Run` (the number of the run, from 0) and `X-Edge-Send-Attempt` (the attempt, from 1).
- **Delivery is at least once**: in rare cases the same attempt may arrive twice. Use those three headers to recognize the repetition.
- **Success** is any 2xx answer. Another status, a network error or a timeout counts as a failure. A redirect (3xx) is not followed and counts as a failure.
- `on_failure_url` receives `{"id", "attempts", "last_status_code", "failed_at"}`, once per failed run. If that call itself fails, it is not tried again.

## Routes

Dates go in and come out as Unix seconds. Every error has the form `{"error": {"code": "…", "message": "…", "fields": {…}}}`: decide by the `code`. The messages are in Portuguese, for people; `fields`, when present, says what is wrong with each field.

| Route | Does |
|---|---|
| `POST /sends` | Registers. 201, or 409 if the `id` already exists |
| `GET /sends?q=&status=&recurring=&limit=&cursor=` | Lists, newest first |
| `GET /sends/:id` | One send (headers masked) |
| `PATCH /sends/:id` | Edits. Only when `agendado` or `pausado` |
| `DELETE /sends/:id` | Removes the send, its schedule and its history |
| `POST /sends/:id/pause` | Removes the schedule; the state becomes `pausado` |
| `POST /sends/:id/resume` | Schedules the next future time again |
| `GET /sends/:id/executions?limit=&cursor=` | The attempts of the last 30 days, newest first |
| `GET /credentials` | The names of the credentials, who changed them and when. Never the values |
| `PUT /credentials/:name` | Creates the credential or replaces its value: `{"value": "…"}` (one line, up to 8 KB) |
| `DELETE /credentials/:name` | Deletes the credential |
| `GET /me` | Who is calling and what they may do |

- **Search** (`q`): a piece of the `id`, of the address or of the comment, with 3 letters or more (`q=example` finds `app.example.com`). With 1 or 2 letters, it finds the ids that start with them.
- **Filters**: `status` is one of the [states](#states); `recurring` is `true` or `false`.
- **Pagination**: `limit` from 1 to 200 (default 50). When there is more, the answer has `next_cursor`: send it as `cursor` to get the next page. There is no total and no "go to page N", on purpose: counting or skipping millions of rows is what would make the list slow.
- **Editing** (`PATCH`): send only what changes. Sending `time` or `recurrence` starts the schedule over; without them, the send keeps waiting for the run it was already waiting for. In `headers`, the object sent replaces the previous one; to keep a stored value without typing it again, send `"********"` for it. A `condition` sent replaces the previous one whole (`null` removes it), and its headers take `"********"` the same way.
- Each attempt in the history has `send_id`, `run`, `attempt`, `scheduled_at`, `started_at`, `duration_ms`, `status_code`, `error` and `response_body` (the first 4 KB of the answer). For a send with a [condition](#condition) there is also `skipped` (true when the condition held the run back: `attempt` is 0 and no request was made), `condition_status_code` (what the check answered) and `condition` (what came of it, in Portuguese, for people).
