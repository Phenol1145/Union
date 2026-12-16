# UniDesign VSCode Extension

Thin-client VSCode extension (`union.unidesign`) for UniDesign SVG vector canvas editing, W3C Design Tokens (`w3c-dtcg`), master components, `productRoot` baking, and Penpot bridge synchronization via UniEngine Gateway (`@uni/gateway-client`).

## Features

- **Activity Bar Sidebar (`unidesign.sidebar`)**: File/Page/Board navigator, quick `+ New File` / `+ New Board`, Studio tab launchers (`Canvas`, `Tokens`, `Components & Bake`), Penpot bridge status badge, and one-click `Bake to productRoot`.
- **Tab 1 - Canvas**: Hierarchical Layer Tree, interactive SVG viewport with zoom/pan, drag-move, 4-corner resize handles, 8px snap-to-grid, CSS Flex/Grid overlay badges, keyboard nudging (`Arrow` / `Shift+Arrow`), 8 shape tools (`frame`, `rect`, `ellipse`, `text`, `path`, `line`, `image`, `component_instance`), Raw SVG import (`design.boardImportSvg`), UniMaterials image/font pickers, W3C Token bindings, and `Where Used` backlinks.
- **Tab 2 - Tokens**: Visual W3C Design Tokens editor with inheritance (`parentSetId`), color swatches, WCAG contrast checker (`design.tokensContrast`), `{group.token}` alias resolution (`design.tokensResolve`), and live compiled previews (`CSS Variables`, `Tailwind`, `TypeScript`, `W3C JSON` via `design.tokensProject`).
- **Tab 3 - Components & Bake**: Master components catalog (`design.componentUpsert` / `design.componentInstantiate`), multi-target `Bake to productRoot` (`svg`, `tokens-json`, `tokens-css`, `tailwind`, `ts`, `html`), and Penpot Bridge configuration/pull/push controls.

## Development & Testing

```bash
npm run compile
npm test
```
