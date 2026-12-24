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
| `url` | yes, or `requests` | Only `https://` on a public address. `localhost`, IPs of internal networks and addresses with a user and password are refused |
| `method` | no | `GET`, `POST`, `PUT`, `PATCH` or `DELETE`. Default `POST` |
| `headers` | no | Object, text → text. Up to 50 headers and 16 KB |
| `body` | no | Text, sent as it is. Up to 64 KB. Not with `GET` |
| `requests` | no | A list of requests, in place of `url`, `method`, `headers` and `body`: every run makes them all at the same time. See [Several requests](#several-requests) |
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

### Several requests

One id may hold several requests, each to its own address. Every run makes them all **at the same time**. Write them in `requests`, in place of the send's own `url`, `method`, `headers` and `body`:

```json
{
  "id": "dependency-watcher",
  "comment": "When the library has a new commit, runs the workflows of everything that depends on it",
  "recurrence": { "every": 1, "unit": "minutes" },
  "retry": { "max_trys": 3, "delay": 20 },
  "condition": {
    "url": "https://api.github.com/repos/acme/library/commits/main",
    "headers": { "Authorization": "Bearer {{GITHUB_TOKEN}}", "User-Agent": "edge-send" },
    "expect": { "status": 200, "body": [{ "field": "sha", "is": "changed" }] }
  },
  "requests": [
    {
      "url": "https://api.github.com/repos/acme/app/actions/workflows/build.yml/dispatches",
      "headers": { "Authorization": "Bearer {{GITHUB_TOKEN}}", "Accept": "application/vnd.github+json", "User-Agent": "edge-send" },
      "body": "{\"ref\":\"main\",\"inputs\":{\"library\":\"{{condition.body.sha}}\"}}"
    },
    {
      "url": "https://api.github.com/repos/acme/site/actions/workflows/deploy.yml/dispatches",
      "headers": { "Authorization": "Bearer {{GITHUB_TOKEN}}", "Accept": "application/vnd.github+json", "User-Agent": "edge-send" },
      "body": "{\"ref\":\"main\"}"
    },
    { "url": "https://chat.example.com/hooks/builds", "body": "{\"text\":\"library is at {{condition.body.sha}}\"}" }
  ]
}
```

This one asks every minute for the last commit of a repository and, each time it is another, starts two workflows and posts a message, the three at once.

| Field | Required | Rule |
|---|---|---|
| `requests` | no | From 1 to 20 requests. Not together with `url`, `method`, `headers` or `body` of the send itself. A list of one is a send with one request |
| `requests[].url` | yes | Same rule as `url` |
| `requests[].method` | no | Default `POST` |
| `requests[].headers` | no | Same rules as `headers`, for each request |
| `requests[].body` | no | Text. Not with `GET`. The bodies of all the requests together take up to 64 KB |

- Everything else is of the send, and so of all its requests: the schedule, the `timeout` (of each request), the `retry`, the `condition` (asked once per run, whatever the number of requests) and `on_failure_url`.
- **A run is a success when every request was answered with 2xx.** If some fail, the next attempt makes only those: a request already answered is not made again in that run. If the attempts run out, the run failed, and `on_failure_url` is told which requests did (`failed_requests`).
- Each request carries `X-Edge-Send-Request`: its place in the list, from 0. The [history](#routes) has one entry per request made, with that same number in `request`.
- Credentials (`{{NAME}}`) and pieces of the condition's answer (`{{condition.…}}`) work in the headers and the body of every request.
- `GET /sends/:id` shows the list in `requests` (`null` in a send with one request). `url`, `method`, `headers` and `body` are always there too: in a send with several requests they repeat the first one. The list of sends shows that first address and `request_count`, and the search looks at that address only. `last_status_code` is the status of the first request that failed in the last attempt, or of the first request when none failed.
- A send registered without `requests` is what it always was: nothing changes for it.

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

A send with a `condition` asks another address first, and goes out only when the answer is the one it expects. It is what chains sends to what happens elsewhere: call a build when a repository changes, send a message when a report is ready, start a step when the one before it answers "done", warn someone when a service stops answering.

```json
{
  "id": "build-on-push",
  "url": "https://ci.example.com/build",
  "body": "{\"commit\":\"{{condition.body.sha}}\"}",
  "recurrence": { "every": 5, "unit": "minutes" },
  "condition": {
    "url": "https://api.example.com/repo/main",
    "headers": { "Authorization": "Bearer {{REPO_TOKEN}}" },
    "expect": {
      "status": { "min": 200, "max": 299 },
      "headers": [{ "name": "content-type", "is": "contains", "value": "json" }],
      "body": [
        { "field": "sha", "is": "changed" },
        { "field": "ci", "is": "equal", "value": "green" }
      ]
    }
  }
}
```

This one asks every 5 minutes for the last commit of `main`, and calls the build, with the commit, each time there is a new one whose tests passed.

| Field | Required | Rule |
|---|---|---|
| `condition.url` | yes | The address to ask. Same rule as `url` |
| `condition.method` | no | Default `GET` |
| `condition.headers` | no | Same rules as `headers`. Credentials (`{{NAME}}`) work here and in the body |
| `condition.body` | no | Text, up to 64 KB. Not with `GET` |
| `condition.expect` | yes | The expected answer, below |
| `condition.on` | no | `match` (default): the send goes out when the answer is the expected one. `mismatch`: when it is not, or when there is no answer at all |

#### The expected answer

`expect` describes the answer part by part. Only the parts given are checked, every part given must hold, and at least one must be given.

| Part | Is |
|---|---|
| `expect.status` | The status, or the range it must be in: `200`, or `{"min": 200, "max": 299}`. From 100 to 599. Absent: any status. A redirect is not followed, so `301` can be expected |
| `expect.headers` | Up to 10 comparisons of headers of the answer: `{"name": "etag", "is": …, "value": …}` |
| `expect.body` | Up to 10 comparisons of the body: `{"field": "job.state", "is": …, "value": …}`. `field` is the path of a field of a JSON body, with the parts separated by dots (`data.status`, `items.0.name`); without it, the comparison is of the whole body, as text |

```json
{ "status": 200 }
{ "status": { "min": 200, "max": 299 }, "body": [{ "field": "job.state", "is": "equal", "value": "done" }] }
{ "body": [{ "field": "queue.pending", "is": "above", "value": 100 }] }
{ "body": [{ "is": "contains", "value": "ready" }] }
{ "headers": [{ "name": "etag", "is": "changed" }] }
```

| `is` | Holds when the header, the body or the field |
|---|---|
| `equal`, `not_equal` | Is `value`, or is not. Spaces and line breaks at both ends do not count, and two numbers are compared as numbers (`10` is `10.0`) |
| `contains`, `not_contains` | Has `value` inside it, or does not |
| `starts_with`, `ends_with` | Starts or ends with `value` |
| `above`, `at_least`, `below`, `at_most` | Is a number greater than, at least, less than or at most the number in `value` |
| `present`, `absent` | Is there, or is not: the header came, the field exists in the JSON (whatever its value, `null` included), the body is not empty. No `value` |
| `changed` | Is different from the last time it counted. The first answer only sets what to compare with. No `value`. Not with `on` `mismatch` |

- `value` is a text or a number, and is required except with `present`, `absent` and `changed`.
- A field that is a text is compared as it is; any other value, as its JSON (`12`, `true`, `{"a":1}`).
- What cannot be read does not hold: a body that is not JSON, a field or a header that is not there (which is what `absent` asks for), a text where a number is compared.
- `changed` looks only at 2xx answers, so an address that is down for a while does not look like a change, twice.
- A change held back by another part is not lost: it is still a change at the next run. In the example above, the commit that arrives while the tests run goes out when they pass. What `changed` compares with is the value the send last went out for.

#### An alert: `on` `mismatch`

With `"on": "mismatch"` the send goes out when the answer is **not** the expected one: another status, a header or a body that does not compare, or no answer at all (network error, timeout). Describe the healthy answer, and the send is the alert:

```json
{
  "id": "app-is-down",
  "url": "https://chat.example.com/alerts",
  "body": "{\"text\":\"health answered {{condition.status}}\"}",
  "recurrence": { "every": 1, "unit": "minutes" },
  "condition": {
    "url": "https://app.example.com/health",
    "on": "mismatch",
    "expect": { "status": { "min": 200, "max": 299 }, "body": [{ "field": "status", "is": "equal", "value": "ok" }] }
  }
}
```

It goes out at every run in which the answer is not the expected one, so the recurrence is how often the alert repeats.

#### Handing the answer to the delivery

The send's `body` and its headers' values can carry pieces of the answer:

| In the send | Becomes |
|---|---|
| `{{condition.status}}` | The status of the answer |
| `{{condition.body}}` | The whole body |
| `{{condition.body.data.id}}` | One field of a JSON body |
| `{{condition.header.etag}}` | One header of the answer |

It is how one step gives its result to the next: the build receives the commit that changed, the message carries the state that was waited for. The pieces do not have to be the ones `expect` looks at.

- A piece that cannot be read (the body is not JSON, the field or the header is not there, there was no answer) goes as nothing.
- Only the first 8192 characters of each go, and 65536 of all together. In a header, line breaks become spaces.
- The value goes in as it is, after the credentials: a `{{NAME}}` inside the answer is not swapped. Inside JSON, a value with quotes or backslashes would break the JSON.
- Retries of the run carry the same values. What names no piece (`{{condition.other}}`), and any `{{condition.…}}` in a send without a condition, is sent as written.

#### How it runs

- The condition is asked **once per run**, before the first attempt. Retries are of the delivery and do not ask again.
- A run whose condition is not met makes no request to the destination. It is kept in the history with `skipped: true` and does **not** count for `recurrence.max_runs`: `{"every": 1, "unit": "minutes", "max_runs": 1}` with a condition means "ask every minute, go out the first time it is met, then finish". Use `recurrence.end_time` to stop asking.
- A send that does not repeat asks once: if the condition is not met, it ends as `concluido` without going out. To wait for something, use a recurrence.
- An address that does not answer is not the expected answer: with `match` the run is held back, with `mismatch` it goes out. A missing credential holds the run back either way, since nothing was asked. The check is not retried and `on_failure_url` is not called: the next run asks again.
- If the delivery uses up its attempts, a change it went out for is not delivered again.
- The check has the send's `timeout`, carries `X-Edge-Send-Id` and `X-Edge-Send-Run`, and reads up to 1 MB of the answer.
- The history says what came of it, in Portuguese: `A resposta é a esperada.`, or the first part that was not: `O status (503) não está entre 200 e 299.`
- Editing a send's condition forgets what `changed` had seen: the next answer sets what to compare with again.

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
- The swap works in `headers` and `body`, of the send, of each of its [requests](#several-requests) and of its [condition](#condition), not in the addresses (`url`).
- The value goes into the body as it is: inside JSON, a value with quotes or backslashes would break the JSON. Common tokens do not have those characters.

## What the destination receives

- The registered request, plus four headers: `X-Edge-Send-Id`, `X-Edge-Send-Run` (the number of the run, from 0), `X-Edge-Send-Request` (which request of the send, from 0: always 0 in a send with one) and `X-Edge-Send-Attempt` (the attempt, from 1).
- **Delivery is at least once**: in rare cases the same attempt may arrive twice. Use those headers to recognize the repetition.
- **Success** is any 2xx answer. Another status, a network error or a timeout counts as a failure. A redirect (3xx) is not followed and counts as a failure.
- `on_failure_url` receives `{"id", "attempts", "last_status_code", "failed_at"}`, once per failed run. From a send with [several requests](#several-requests) it also receives `failed_requests`, the places of the ones that failed (`[1, 2]`), and `last_status_code` is of the first of them. If that call itself fails, it is not tried again.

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
- **Editing the requests**: a send with one request is edited by `url`, `method`, `headers` and `body`, as always. A send with several is edited by `requests`, which replaces the list whole; sending one of those four fields to it, without `requests`, is refused. `requests` on a send with one request turns it into one with several, and `"requests": null` goes back to one, the first. In a list, `"********"` keeps the value stored for a request **to the same address**: a request whose address is new needs its header values written.
- Each attempt in the history has `send_id`, `run`, `request` (which request of the send it was of, from 0), `attempt`, `scheduled_at`, `started_at`, `duration_ms`, `status_code`, `error` and `response_body` (the first 4 KB of the answer). For a send with a [condition](#condition) there is also `skipped` (true when the condition held the run back: `attempt` is 0 and no request was made), `condition_status_code` (what the check answered) and `condition` (what came of it, in Portuguese, for people).
