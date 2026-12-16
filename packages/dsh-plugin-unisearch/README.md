# @union/dsh-plugin-unisearch

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniSearch**.

## Registered Tools

All calls automatically attach `actor: 'agent'` and `agentSlotId` (`process.env.UNION_DSH_SLOT_ID || config.agentSlotId`) so agent web activity streams live into the UniSearch Observer.

- `unisearch_web` -> `search.query` (`{ q, limit?, actor: 'agent', agentSlotId? }`)
- `unisearch_fetch` -> `search.fetch` (`{ url, mode: 'markdown', maxChars?, actor: 'agent', agentSlotId? }`)
- `unisearch_clip` -> `search.clip` (`{ url, title, excerpt?, tags?, actor: 'agent', agentSlotId? }`)

## Configuration

- `serverUrl`: UniEngine Gateway base URL (fallback: `UNI_SERVER_URL` -> `~/.union/active-server.json` -> `http://127.0.0.1:47290`)
- `token`: Optional Bearer token (fallback: `UNION_GATEWAY_TOKEN`)
- `agentSlotId`: Optional fallback DSH slot identifier when `UNION_DSH_SLOT_ID` is unset
- `timeoutMs`: Optional default RPC timeout in milliseconds
