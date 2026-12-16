# @union/dsh-plugin-unimanager

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniManager**.

## Registered Tools

- `unimanager_project_list` -> `manager.projectList` (`{}`)
- `unimanager_issue_list` -> `manager.issueList` (`{ projectId?, projectKey?, stateGroup?, stateName?, priority?, issueType?, assigneeRef?, cycleId?, moduleId?, label?, search?, limit?, offset? }`)
- `unimanager_issue_create` -> `manager.issueCreate` (`{ projectIdOrKey, title, descriptionMd?, stateGroup?, stateName?, priority?, issueType?, labels?, assigneeRefs?, cycleId?, moduleId?, dueDate? }`)
- `unimanager_issue_update` -> `manager.issueUpdate` (`{ idOrIdentifier, title?, descriptionMd?, stateGroup?, stateName?, priority?, issueType?, labels?, assigneeRefs?, cycleId?, moduleId?, dueDate? }`)
- `unimanager_cycle_list` -> `manager.cycleList` (`{ projectIdOrKey? }`)
- `unimanager_module_list` -> `manager.moduleList` (`{ projectIdOrKey? }`)

## Configuration

The plugin sends UniEngine JSON requests to `POST /rpc`. It accepts only responses with matching `id`, `ns` and `method`, `ok: true` and no `error` field. It rejects redirects.

- `serverUrl` sets the gateway base URL. Fallbacks in order are `UNI_SERVER_URL`, `active-server.json` in `UNI_STATE_DIR` (default `~/.union`), then `http://127.0.0.1:47290`.
- `token` overrides `UNION_GATEWAY_TOKEN`. The plugin sends it in both the Bearer header and `auth.token`. Use a trusted gateway and redact headers and request bodies.
- `timeoutMs` sets a fallback timeout in milliseconds. Tool-specific timeouts take precedence.
