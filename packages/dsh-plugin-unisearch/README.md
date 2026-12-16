# @union/dsh-plugin-unisearch

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniSearch**.

## Registered Tools

All calls automatically attach `actor: 'agent'` and `agentSlotId` (`process.env.UNION_DSH_SLOT_ID || config.agentSlotId`) so agent web activity streams live into the UniSearch Observer.

- `unisearch_web` -> `search.query` (`{ q, limit?, actor: 'agent', agentSlotId? }`)
- `unisearch_fetch` -> `search.fetch` (`{ url, mode: 'markdown', maxChars?, actor: 'agent', agentSlotId? }`)
- `unisearch_clip` -> `search.clip` (`{ url, title, excerpt?, tags?, actor: 'agent', agentSlotId? }`)

## Configuration

The plugin sends UniEngine JSON requests to `POST /rpc`. It accepts only responses with matching `id`, `ns` and `method`, `ok: true` and no `error` field. It rejects redirects.

- `serverUrl` sets the gateway base URL. Fallbacks in order are `UNI_SERVER_URL`, `active-server.json` in `UNI_STATE_DIR` (default `~/.union`), then `http://127.0.0.1:47290`.
- `token` overrides `UNION_GATEWAY_TOKEN`. The plugin sends it in both the Bearer header and `auth.token`. Use a trusted gateway and redact headers and request bodies.
- `agentSlotId` supplies a fallback DSH slot identifier when `UNION_DSH_SLOT_ID` is unset.
- `timeoutMs` sets a fallback timeout in milliseconds. Tool-specific timeouts take precedence.
