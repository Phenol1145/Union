# UniManager (`union.unimanager`)

Thin-client VSCode extension for Plane-compatible project management, Kanban boards, cycles, roadmaps, UniAgents dispatch, and UniEngine Gateway sync via `@uni/gateway-client` (`manager.*` and `agents.*`).

## Features

- **Sidebar Webview (`unimanager.sidebar`)**: Project switcher, `+ New Project` form, active cycle progress bar (points completed/total), issues/modules/milestones counts, quick `+ New Issue`, Plane Bridge status badge, `Open Workbench` tab launchers (`Kanban`, `List`, `Cycles`, `Roadmap`), and quick `Bake Report`.
- **Workbench Panel (`unimanager.workbench`)**:
  1. **Kanban Board**: Columns from `project.workflowStates`, native HTML5 drag-and-drop and keyboard/button transitions, priority/label/assignee (`human:*` and `agent:*`) pills, cycle/module badges, inline `+ Quick Create Issue`, and slide-over Issue Detail Drawer (comments, semantic links `BLOCKS`/`IMPLEMENTS`/`DERIVED_FROM`, and `Dispatch to UniAgents`).
  2. **List & Triage**: Dense filterable/searchable issue table (`stateGroup`, `priority`, `assigneeRef`, `cycleId`, `moduleId`, `search`) with multi-select checkboxes and Bulk Action Toolbar (`issueBulkUpdate`).
  3. **Cycles & Burndown**: Create/activate/complete cycles, burndown metrics, pure inline `<svg>` Burndown Chart (ideal vs actual remaining points), and critical `BLOCKS` chain inspector.
  4. **Modules, Roadmap & Sync/Bake**: Module progress cards, Milestone gate checklist, pure inline `<svg>` Roadmap Gantt Timeline, one-click Bake to `productRoot` (`report`, `burndown`, `release-notes`), and Plane API & Webhook Bridge (`POST /webhooks/plane`) configuration and sync (`pull`, `push`, `bidi`).

## Commands

- `unimanager.openWorkbench` - UniManager: Open Workbench
- `unimanager.refresh` - UniManager: Refresh
- `unimanager.createProject` - UniManager: Create Project
- `unimanager.createIssue` - UniManager: Create Issue
- `unimanager.bakeProduct` - UniManager: Bake Product Report
- `unimanager.setServerUrl` - UniManager: Configure UniEngine Server URL
- `unimanager.checkServer` - UniManager: Reconnect UniEngine Server
