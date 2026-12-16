# @union/dsh-plugin-unilab

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniLab**.

## Registered Tools

- `unilab_eval` -> `lab.ptc.exec` (`{ code, sessionId?, timeoutMs? }`)
- `unilab_traces` -> `lab.traces.list` (`{ limit? }`)
- `unilab_notebook_run` -> `lab.notebooks.run` (`{ path, cellIndex? }`)

## Configuration

- `serverUrl`: UniEngine Gateway base URL (fallback: `UNI_SERVER_URL` -> `~/.union/active-server.json` -> `http://127.0.0.1:47290`)
- `token`: Optional Bearer token (fallback: `UNION_GATEWAY_TOKEN`)
- `timeoutMs`: Optional default RPC timeout in milliseconds
