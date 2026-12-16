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

- `serverUrl`: UniEngine Gateway base URL (fallback: `UNI_SERVER_URL` -> `~/.union/active-server.json` -> `http://127.0.0.1:47290`)
- `token`: Optional Bearer token (fallback: `UNION_GATEWAY_TOKEN`)
- `timeoutMs`: Optional default RPC timeout in milliseconds
