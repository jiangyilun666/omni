# OneBot 11 gateway verification (QQ)

Status: **loopback conformance verified; real NapCat/LLOneBot gateway verification NOT EXECUTED in this environment** — no OneBot gateway, QQ account or gateway access token existed here. This document says exactly what was proven, what was not, and how a maintainer runs the real check in one command.

## 1. What is verified here (loopback double)

The adapter (`src/core/connectors/onebot.ts`) is exercised through the real HTTP transport against a loopback OneBot 11 gateway double (`tests/helpers/mock-onebot.ts`). It validates:

- `get_login_info` verification (token optional; wrong token → 401 → `CONN_TOKEN_EXPIRED`);
- `get_friend_list` / `get_group_list` resolution by nickname, remark, numeric id and trailing-群-tolerant group name; unknown → `CONN_NOT_FOUND`;
- `send_private_msg` / `send_group_msg` with text, http(s) image URLs, **local base64 images** (`base64://…` image segments) and optional captions;
- **local files** through `upload_private_file` / `upload_group_file` with `base64://…` + file name, followed by an optional caption text message;
- request validation before any HTTP call: invalid/ambiguous media, invalid base64/MIME, bad file names, oversized payloads (images ≤5 MB, files ≤8 MB), non-http(s) URLs;
- HTTP/retcode/network failure mapping (401/403/404/429/500/retcode 1200/1403/1500), bounded error text, and that the access token never appears in a URL, URL query, error, summary, output, audit or log;
- the full chat → plan → approval → execute path through the store, including ClarifyCard, attachment metadata-only persistence, restart recovery (`CONN_ATTACHMENT_UNAVAILABLE` / re-attach) and the local registry.

Suites: `tests/onebot.test.ts`, `tests/qq-image.test.ts`, `tests/qq-local.test.ts`, `tests/local-attachment-recovery.test.ts` (plus `tests/e2e-onebot.test.ts` skipped without env).

## 2. What was NOT verified here

- **No real gateway was contacted.** A probe of common local ports (3000, 3001, 5700, 6800, 8080 on 127.0.0.1) found no listener; no `ONEBOT_*`/`NAPCAT_*`/`LLONE*` environment variables or QQ account were available. No claim of real-gateway success is made.
- **Real media sends were not exercised.** `upload_private_file`, `upload_group_file` and `base64://` image segments are supported by documented NapCat / LLOneBot behavior (and the loopback double), but a gateway version/configuration may differ; this must be confirmed on the real gateway.
- **Token/authentication variants** (no token vs Bearer token vs gateway IP allowlist) are covered against the double only.

## 3. How to run the real check

Set up a local gateway first (for example NapCat or LLOneBot exposing the OneBot 11 **HTTP** API; the default assumed base URL is `http://127.0.0.1:3000`). Then from the repository root:

```bash
# Phase A — read-only (safe, no messages sent)
ONEBOT_BASE_URL=http://127.0.0.1:3000 \
ONEBOT_TOKEN=<your gateway access token, omit if none> \
pnpm test:e2e:onebot

# Optional: prove a known friend / group resolves by name
ONEBOT_BASE_URL=http://127.0.0.1:3000 ONEBOT_TOKEN=... \
ONEBOT_TEST_FRIEND_NAME=张三 ONEBOT_TEST_GROUP_NAME=摸鱼群 \
pnpm test:e2e:onebot

# Phase B — opt-in real sends (intrusive: sends one image, one small file and captions
# to the friend with this QQ id). Use a test account you control.
ONEBOT_BASE_URL=http://127.0.0.1:3000 ONEBOT_TOKEN=... \
ONEBOT_TEST_FRIEND_ID=<your QQ id or a test friend's QQ id> \
ONEBOT_E2E_SEND=1 \
pnpm test:e2e:onebot
```

What each phase does:

| Phase | Calls | Pass condition |
| --- | --- | --- |
| A | `get_login_info` | `verifyOneBot` returns `ok` + nickname (or QQ id); token never echoed |
| A | `get_friend_list` (via `friend.find`) | known name resolves with `user_id`; if no name is configured, an unlikely name returns `CONN_NOT_FOUND` (proves the list endpoint answered; gateway/network errors fail the test) |
| A | `get_group_list` (via `friend.find`, group: true) | same, with `group_id` |
| B | `send_private_msg` with `image` `{file: "base64://…"}` | step returns `ok`, summary `image: true` |
| B | `upload_private_file` with `file: "base64://…"`, `name` + caption `send_private_msg` | step returns `ok`, summary `file: true` |

**When it passes**, paste the terminal output (it prints one line per step, without the token) into this file under a new "Real gateway evidence" section, plus the gateway name/version, OS and date. Until then this section is intentionally absent — no fabricated evidence.

### Expected real-gateway differences / troubleshooting

- `invalid-json` / `CONN_BAD_RESPONSE`: the configured base URL is not the OneBot 11 **HTTP** endpoint (check the gateway's HTTP server port, not its WebSocket port).
- `CONN_TOKEN_EXPIRED` / `CONN_FORBIDDEN`: access token mismatch or IP allowlist; set/remove `ONEBOT_TOKEN` to match the gateway.
- **Local image** rejected by the gateway: ensure the gateway version supports `base64://` in image segments; some configurations expect a URL/path instead. Image URL sending (`给X发 QQ 图片：https://…`) remains available.
- **Local file** rejected (`upload_private_file` / `upload_group_file`): some gateway builds only accept local paths or URLs for `file` (e.g. when base64 file sending is disabled, or a Dockerized gateway cannot read host paths). Capture the gateway's retcode/message; Omni currently supports `base64://` upload only — do not work around it by disabling validation. Report the gateway version so the adapter can add a compatibility path honestly.
- Caption failure after a successful upload returns a failure code with `{ file: true, caption: false }` in the summary; the file may already have been delivered. Check the chat before retrying.
- Never paste your gateway token into an issue or this file; redact it from logs.

### Protocol references

- OneBot 11 HTTP API (`send_private_msg`, `send_group_msg`, `get_friend_list`, `get_group_list`, `get_login_info`; NapCat/LLOneBot extensions `upload_private_file`, `upload_group_file`): standard OneBot 11 vocabulary.
- NapCat and LLOneBot are third-party QQ gateway implementations, not affiliated with Omni. Their support for `base64://` media and upload endpoints depends on their version and configuration; see their own documentation (e.g. LLOneBot's file/media handling docs) for current behavior.
