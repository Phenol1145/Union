# @union/dsh-plugin-unianki

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniAnki**.

## Registered Tools

- `unianki_list_decks` -> `cards.listDecks` (`{}`)
- `unianki_get_queue` -> `cards.getQueue` (`{ deckId?, lectureId?, limit? }`)
- `unianki_upsert_note` -> `cards.upsertNote` (`{ modelId, fields, id?, deckId?, tags?, lectureIds?, sourcePointer? }`)

## Configuration

- `serverUrl`: UniEngine Gateway base URL (fallback: `UNI_SERVER_URL` -> `~/.union/active-server.json` -> `http://127.0.0.1:47290`)
- `token`: Optional Bearer token (fallback: `UNION_GATEWAY_TOKEN`)
- `timeoutMs`: Optional default RPC timeout in milliseconds
