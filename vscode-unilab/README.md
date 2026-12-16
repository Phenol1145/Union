# UniLab (`union.unilab`)

Thin-client VSCode extension for UniEngine `lab.*` and `ptc.*` capabilities via `@uni/gateway-client`.

## Features

- **Sidebar Webview (`unilab.sidebar`)**: Live IPython/PTC kernel status (`ipythonVersion`, `nbformatVersion`, `backendMode`), active session list, recent `.ipynb` notebooks, quick tab launchers, and quick actions (`Refresh`, `Export Traces .ipynb`, `Reset Session`).
- **Workbench Panel (`unilab.workbench`)**:
  1. **Traces**: Filterable (`source`, `ok`, `agentName`, `search`), sortable tool-call trace stream with WS auto-refresh toggle, `.ipynb` trace export, trace clearing, and rich output inspector (`text/plain`, `image/png`, safe `text/html` preview).
  2. **Analytics**: KPI cards (`totalCalls`, `successRate`, `avgDurationMs`, `p50DurationMs`, `p95DurationMs`), inline `<svg>` charts (time-series call volume & errors, top tools bars, agent & source breakdowns), slowest calls, and recent errors tables.
  3. **Notebook + Variable Inspector**: `.ipynb` selector, `+ New Notebook`, `Save`, multi-cell code/markdown editor with `Run Cell` via `client.lab.executeCell`, rich cell output rendering, and persistent IPython Variable Inspector (`listSessions`, `inspectVars`, `resetSession`, `closeSession`).

## Commands

- `unilab.openWorkbench` - UniLab: Open Workbench
- `unilab.refresh` - UniLab: Refresh
- `unilab.exportTracesNotebook` - UniLab: Export Traces as Notebook
- `unilab.resetSession` - UniLab: Reset IPython PTC Session
- `unilab.setServerUrl` - UniLab: Configure UniEngine Server URL
- `unilab.checkServer` - UniLab: Reconnect UniEngine Server
