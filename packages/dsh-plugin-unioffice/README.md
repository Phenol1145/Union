# @union/dsh-plugin-unioffice

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniOffice**.

## Registered Tools

- `unioffice_health` -> `office.health` (`{ sofficePath?, force? }`)
- `unioffice_inspect` -> `office.inspect` (`{ fileName, path?, contentBase64?, sofficePath?, timeoutMs? }`)
- `unioffice_convert` -> `office.convert` (`{ fileName, targetFormat, path?, contentBase64?, sofficePath?, timeoutMs? }`)

## Configuration

- `serverUrl`: UniEngine Gateway base URL (fallback: `UNI_SERVER_URL` -> `~/.union/active-server.json` -> `http://127.0.0.1:47290`)
- `token`: Optional Bearer token (fallback: `UNION_GATEWAY_TOKEN`)
- `timeoutMs`: Optional default RPC timeout in milliseconds
