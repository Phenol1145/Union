# UniTime (Clock & Structured Activity Manager)

Standalone VSCode extension (`union.unitime`) for UniTime:

- **Live Status Bar Clock**: Zero-polling idle indicator (`UniTime`) and in-memory 1s ticking for Free and Plan (TimeTable) modes with segment completion notifications.
- **Structured Activity Tree**: Recursive sidebar TreeView (`事项树`) with default-child bucket badges, aggregated today/all-time durations, and quick Free/Plan start actions.
- **TimeTable Presets**: Sidebar list (`时间表预设`) and full visual segment editor in the single-instance UniTime Workbench.
- **UniEngine Gateway Sync**: Thin HTTP `/rpc` + WebSocket `/ws` client targeting `ns: "time"` with strict zero-idle-traffic event filtering and `system.registerPage` session restore.
