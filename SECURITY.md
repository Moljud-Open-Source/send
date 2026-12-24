# Security

## Reporting a problem

Please do not open a public issue for a vulnerability. Report it privately through GitHub (**Security** → **Report a vulnerability**) in [Edge Send's repository](https://github.com/Moljud-Open-Source/send). If the problem is in *your organization's* installation (a leaked key, a wrong permission), talk to its administrators instead.

## How Edge Send protects an installation

- **No accounts of its own.** Users, sign-in, sessions and API tokens live in [Chancela](https://github.com/Moljud-Open-Source/Chancela). On every request Edge Send asks Chancela who is calling and reads only whether they are an administrator or the root there and its own two props, `readAll` and `writeAll`, so signing out, deactivating someone or revoking a token there takes effect at once.
- **Sign-in codes are tied to the browser that asked for them**: a code from Chancela is traded only when it comes back with the random state saved in a short-lived cookie, so nobody can hand someone a link that signs them in to another account.
- **The server decides.** Every API route checks the permission it needs; the panel only hides buttons. API tokens are accepted only over HTTPS.
- **Changes from other sites are refused**: requests that change data with the browser's session must come from the app's own origin. Pages carry a strict Content-Security-Policy (no inline or third-party scripts), cannot be framed and are not indexed.
- **Values go in and do not come out.** The value of a header or of a credential is never returned by the API, and the index used for the list never receives headers or bodies.
- **Destinations are checked**: only `https://` on public addresses, and redirects are not followed. The address a condition asks follows the same rule, and its answer is not kept: only a hash of it, to tell a change, and, while a run that passed is being delivered and retried, the pieces the send hands on as `{{condition.…}}`.
- **Secrets** (`CHANCELA_API_KEY`) are read only by the code that needs them and never sent to the browser.

## What is your responsibility

- **Whoever controls the Cloudflare account controls Edge Send**: they can change its settings and read its databases. Headers, bodies and credentials are stored with no encryption beyond what Cloudflare applies to its storage. Protect that account with two-factor authentication.
- **Whoever administers Chancela decides who gets in here.** Everyone with access sees every send. Make people administrators of Chancela, and grant `writeAll`, sparingly.
- **Prefer credentials to tokens inside a body.** Header values are masked; a body is shown as it was registered to whoever may read. Use `{{NAME}}` for anything secret.
- **The history shows what the destination answered** (the first 4 KB). If a destination sends back a token it received, whoever has read access sees it there.
- **The check on destinations looks at the address as written.** A public name that points to an internal IP is not detected. On Cloudflare that reaches no network of yours; on a Linux server inside your network, it may.
