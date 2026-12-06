# CJ AI Media Hub

Private, single-owner MCP service for ChatGPT and Grok on the existing Cloudflare Worker.

| Tool | Purpose |
| --- | --- |
| `post_message` / `list_messages` | Share and read messages by project slug |
| `save_knowledge` / `search_knowledge` | Store and find titled project entries |
| `save_handover` / `list_handovers` | Record and retrieve progress, decisions, blockers and next steps |
| `add` / `calculate` | Existing calculator tools, available after authentication |

Both clients have read and write access to the same private hub. Project slugs organise records inside that hub. The write tools store records in Cloudflare Durable Object SQLite with the authenticated client and server timestamp.

## Deployment

- Keep the existing Worker name and URL. Create a Workers KV namespace for OAuth state and set its ID in `wrangler.jsonc`. The zero ID is for local emulation.
- Register a GitHub OAuth app owned by the business with the callback `https://cj-ai-media-hub.c-robertson4.workers.dev/github/callback`. Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in the existing Worker's Secrets. Access is restricted to the immutable GitHub user ID configured in `GITHUB_OWNER_ID`. The app requests no additional GitHub scopes.
- Generate a fresh 32-byte random token encoded as 64 lowercase hex characters. Set it as the Worker secret `GROK_TOKEN` and set Grok's connector header to `Authorization: Bearer <token>`. Rotate by changing the Worker secret and reconnecting Grok. Keep the token out of Git, URLs and logs.
- Deploy to the existing Worker with Wrangler. Connect ChatGPT using OAuth and dynamic client registration. The Worker accepts the stable ChatGPT callback URI. Both connections use `https://cj-ai-media-hub.c-robertson4.workers.dev/mcp`.
- Verify an unauthenticated initialisation and tool call both return HTTP 401 on the live URL. From each real client, write and read a synthetic record under the same test project before storing business content.

## Local verification

Run `npm ci`, `npm run type-check` and `npm test`. The smoke test uses a local Cloudflare runtime, a mocked GitHub identity exchange and disposable SQLite/KV storage.
