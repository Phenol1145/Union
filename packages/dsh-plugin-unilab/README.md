# @union/dsh-plugin-unilab

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniLab**.

## Registered Tools

- `unilab_eval` -> `lab.ptc.exec` (`{ code, sessionId?, timeoutMs? }`)
- `unilab_traces` -> `lab.listTraces` (`{ limit? }`)
- `unilab_notebook_run` -> `lab.openNotebook` then `lab.executeCell` (`{ path, cellIndex? }`). A Vault-relative Python notebook is read once. Execute the requested code cell or all nonempty code cells in order. Stop on failure and return outputs without saving over the notebook.

## Configuration

The plugin sends UniEngine JSON requests to `POST /rpc`. It accepts only responses with matching `id`, `ns` and `method`, `ok: true` and no `error` field. It rejects redirects.

- `serverUrl` sets the gateway base URL. Fallbacks in order are `UNI_SERVER_URL`, `active-server.json` in `UNI_STATE_DIR` (default `~/.union`), then `http://127.0.0.1:47290`.
- `token` overrides `UNION_GATEWAY_TOKEN`. The plugin sends it in both the Bearer header and `auth.token`. Use a trusted gateway and redact headers and request bodies.
- `timeoutMs` sets a fallback timeout in milliseconds. Tool-specific timeouts take precedence.
