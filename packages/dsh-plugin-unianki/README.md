# @union/dsh-plugin-unianki

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniAnki**.

## Registered Tools

- `unianki_list_decks` -> `cards.listDecks` (`{}`)
- `unianki_get_queue` -> `cards.getQueue` (`{ deckId?, lectureId?, limit? }`)
- `unianki_upsert_note` -> `cards.upsertNote` (`{ modelId, fields, id?, deckId?, tags?, lectureIds?, sourcePointer? }`)

## Configuration

The plugin sends UniEngine JSON requests to `POST /rpc`. It accepts only responses with matching `id`, `ns` and `method`, `ok: true` and no `error` field. It rejects redirects.

- `serverUrl` sets the gateway base URL. Fallbacks in order are `UNI_SERVER_URL`, `active-server.json` in `UNI_STATE_DIR` (default `~/.union`), then `http://127.0.0.1:47290`.
- `token` overrides `UNION_GATEWAY_TOKEN`. The plugin sends it in both the Bearer header and `auth.token`. Use a trusted gateway and redact headers and request bodies.
- `timeoutMs` sets a fallback timeout in milliseconds. Tool-specific timeouts take precedence.
