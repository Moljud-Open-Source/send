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
- The swap works in `headers` and `body`, not in the address (`url`).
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
- **Editing** (`PATCH`): send only what changes. Sending `time` or `recurrence` starts the schedule over; without them, the send keeps waiting for the run it was already waiting for. In `headers`, the object sent replaces the previous one; to keep a stored value without typing it again, send `"********"` for it.
- Each attempt in the history has `send_id`, `run`, `attempt`, `scheduled_at`, `started_at`, `duration_ms`, `status_code`, `error` and `response_body` (the first 4 KB of the answer).
