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

- `serverUrl`: UniEngine Gateway base URL (fallback: `UNI_SERVER_URL` -> `~/.union/active-server.json` -> `http://127.0.0.1:47290`)
- `token`: Optional Bearer token (fallback: `UNION_GATEWAY_TOKEN`)
- `timeoutMs`: Optional default RPC timeout in milliseconds
