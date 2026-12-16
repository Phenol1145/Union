# @union/dsh-plugin-unistorage

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniStorage**.

## Registered Tools

- `unistorage_views_list` -> `storage.views.list` (`{}`)
- `unistorage_views_query` -> `storage.views.query` (`{ viewId?, limit? }`)
- `unistorage_system_tables_list` -> `storage.systemTables.list` (`{}`)
- `unistorage_system_tables_query` -> `storage.systemTables.query` (`{ tableId, search?, limit?, offset?, syncFile? }`)
- `unistorage_meta_patch_field` -> `storage.meta.patchField` (`{ physicalId, field, value?, entryKind? }`)
- `unistorage_mounts_list` -> `storage.mounts.list` (`{ role? }`)

## Configuration

The plugin sends UniEngine JSON requests to `POST /rpc`. It accepts only responses with matching `id`, `ns` and `method`, `ok: true` and no `error` field. It rejects redirects.

- `serverUrl` sets the gateway base URL. Fallbacks in order are `UNI_SERVER_URL`, `active-server.json` in `UNI_STATE_DIR` (default `~/.union`), then `http://127.0.0.1:47290`.
- `token` overrides `UNION_GATEWAY_TOKEN`. The plugin sends it in both the Bearer header and `auth.token`. Use a trusted gateway and redact headers and request bodies.
- `timeoutMs` sets a fallback timeout in milliseconds. Tool-specific timeouts take precedence.
