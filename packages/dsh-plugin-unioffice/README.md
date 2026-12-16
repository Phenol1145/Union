# @union/dsh-plugin-unioffice

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniOffice**.

## Registered Tools

- `unioffice_health` -> `office.health` (`{ sofficePath?, force? }`)
- `unioffice_inspect` -> `office.inspect` (`{ fileName, path?, contentBase64?, sofficePath?, timeoutMs? }`)
- `unioffice_convert` -> `office.convert` (`{ fileName, targetFormat, path?, contentBase64?, sofficePath?, timeoutMs? }`)

## Configuration

The plugin sends UniEngine JSON requests to `POST /rpc`. It accepts only responses with matching `id`, `ns` and `method`, `ok: true` and no `error` field. It rejects redirects.

- `serverUrl` sets the gateway base URL. Fallbacks in order are `UNI_SERVER_URL`, `active-server.json` in `UNI_STATE_DIR` (default `~/.union`), then `http://127.0.0.1:47290`.
- `token` overrides `UNION_GATEWAY_TOKEN`. The plugin sends it in both the Bearer header and `auth.token`. Use a trusted gateway and redact headers and request bodies.
- `timeoutMs` sets a fallback timeout in milliseconds. Tool-specific timeouts take precedence.
