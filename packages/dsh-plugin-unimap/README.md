# @union/dsh-plugin-unimap

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniMap**.

## Registered Tools

- `unimap_vault_list` -> `vault.list` (`{ dir? }`)
- `unimap_vault_read_text` -> `vault.readText` (`{ file }`)
- `unimap_vault_write_text` -> `vault.writeText` (`{ file, text }`)
- `unimap_umt_get` -> `unidit.umt.get` (`{}`)

## Configuration

- `serverUrl`: UniEngine Gateway base URL (fallback: `UNI_SERVER_URL` -> `~/.union/active-server.json` -> `http://127.0.0.1:47290`)
- `token`: Optional Bearer token (fallback: `UNION_GATEWAY_TOKEN`)
- `timeoutMs`: Optional default RPC timeout in milliseconds
