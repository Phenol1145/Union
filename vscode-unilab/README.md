# UniLab (`union.unilab`)

UniLab uses UniGateway to display traces and analytics. UniFlowEngine runs approved JavaScript cell revisions in an isolated QuickJS worker.

## Features

- The sidebar shows service status, recent notebooks and trace exports. The session controls describe legacy sessions when available.
- The workbench provides three views.
  1. **Traces** can be filtered, sorted and exported to a notebook.
  2. **Analytics** summarizes call volumes, durations and failures.
  3. **Notebook** lets you edit and save cells. Run Cell requires a saved cell linked to an approved tensor element and a fixed numeric revision. The extension checks the source and sends the reference to the task service. Use the operation ID to check or cancel the task. A committed result must match that element and revision. Other languages need a supported execution provider.

The legacy IPython session controls do not enable local code execution.

## Commands

- `unilab.openWorkbench` - UniLab: Open Workbench
- `unilab.refresh` - UniLab: Refresh
- `unilab.exportTracesNotebook` - UniLab: Export Traces as Notebook
- `unilab.resetSession` - UniLab: Reset IPython PTC Session
- `unilab.setServerUrl` - UniLab: Configure UniGateway URL
- `unilab.checkServer` - UniLab: Reconnect UniGateway
