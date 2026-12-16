# Union icon system

```
python3 build.py      # regenerate dist/mono, dist/tile, dist/preview.html
./export_png.sh       # rasterise tiles to dist/png/*-128.png / *-256.png
```

| Component  | Silhouette (outer shape)        | ∪ family trait         |
|------------|---------------------------------|------------------------|
| Union      | two interlocking links (∪ + ∩)  | the links themselves   |
| Uniengine  | 8-tooth gear                    | ∪-shaped hub           |
| Unimap     | tri-fold map, zig-zag edges     | ∪ on centre panel      |
| Unipapers  | fanned stack of 3 sheets        | ∪ on front sheet       |
| Unidoc     | dog-eared page + pencil         | ∪ on the page          |
| Uniagents  | robot head, antenna, ears       | ∪ is the smile         |
| Unidataset | database cylinder               | band separators = ∪ arcs |

## VS Code usage

- `package.json` → `"icon": "media/union-128.png"` (Marketplace needs PNG, ≥128 px).
- Activity bar / view containers → `dist/mono/<name>.svg` (24×24, monochrome; VS Code tints it).

```jsonc
"viewsContainers": {
  "activitybar": [
    { "id": "unimap", "title": "Unimap", "icon": "media/unimap.svg" }
  ]
}
```

## Adding a component

Add a `g_<name>(p)` function in `build.py` that draws a **filled** 24-grid shape whose
outer contour differs from all others, cut a ∪ (`u_path` + `cut`) into it, then append it
to `ICONS` with a gradient pair.
