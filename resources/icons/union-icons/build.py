#!/usr/bin/env python3
"""
Union icon system generator.

All glyphs are designed on a 24x24 grid as *filled silhouettes* with
negative-space cut-outs (SVG masks). The shared family trait is a "∪"
(set-union) shaped cut-out; the outer silhouettes are deliberately different
so each icon stays recognizable when rendered as a single flat colour.

Outputs (in ./dist):
  mono/<name>.svg      24x24 monochrome (currentColor) – VS Code activity bar / views
  tile/<name>.svg      128x128 coloured app tile – Marketplace / README
  preview.html         side-by-side colour / mono / silhouette / blur test sheet
"""
import math
import os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dist")


# ---------------------------------------------------------------- helpers
def u_path(cx, top, r, leg):
    """∪ shape: two legs of length `leg` joined by a half circle of radius r."""
    return (f"M{cx - r:.2f} {top:.2f}V{top + leg:.2f}"
            f"A{r} {r} 0 0 0 {cx + r:.2f} {top + leg:.2f}V{top:.2f}")


def cut(d, sw, cap="round"):
    """Black stroke inside a mask = a cut-out."""
    return (f'<path d="{d}" fill="none" stroke="#000" stroke-width="{sw}" '
            f'stroke-linecap="{cap}" stroke-linejoin="round"/>')


def mask(mid, *cuts):
    return (f'<mask id="{mid}" maskUnits="userSpaceOnUse" x="-4" y="-4" width="32" height="32">'
            f'<rect x="-4" y="-4" width="32" height="32" fill="#fff"/>{"".join(cuts)}</mask>')


# ---------------------------------------------------------------- glyphs
# Each glyph(p) returns SVG markup in the 24-grid; `p` is a unique id prefix.
# Fill colour is inherited (fill="currentColor" on the parent).

def g_union(p):
    """Union – two interlocking links: a ∪ and a ∩ (collaboration)."""
    # point-symmetric about (12,12); crossings at (13.5,6.96) and (10.5,17.04)
    U = "M4.5 1.8V12.8A4.5 4.5 0 0 0 13.5 12.8V1.8"
    N = "M10.5 22.2V11.2A4.5 4.5 0 0 1 19.5 11.2V22.2"
    s = 'fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"'
    return (
        f'<clipPath id="{p}c1"><circle cx="13.5" cy="6.96" r="3.1"/></clipPath>'
        f'<clipPath id="{p}c2"><circle cx="10.5" cy="17.04" r="3.1"/></clipPath>'
        f'<mask id="{p}m1" maskUnits="userSpaceOnUse" x="-4" y="-4" width="32" height="32">'
        f'<rect x="-4" y="-4" width="32" height="32" fill="#fff"/>'
        f'<path d="{N}" fill="none" stroke="#000" stroke-width="5.9" clip-path="url(#{p}c1)"/></mask>'
        f'<mask id="{p}m2" maskUnits="userSpaceOnUse" x="-4" y="-4" width="32" height="32">'
        f'<rect x="-4" y="-4" width="32" height="32" fill="#fff"/>'
        f'<path d="{U}" fill="none" stroke="#000" stroke-width="5.9" clip-path="url(#{p}c2)"/></mask>'
        f'<g transform="rotate(45 12 12) translate(12 12) scale(.86) translate(-12 -12)">'
        f'<path d="{U}" {s} mask="url(#{p}m1)"/>'
        f'<path d="{N}" {s} mask="url(#{p}m2)"/></g>'
    )


def g_engine(p):
    """Uniengine – gear with a ∪-shaped hub (the core that drives everything)."""
    cx = cy = 12
    teeth, r_root, r_tip = 8, 8.0, 10.9
    d = ""
    for i in range(teeth):
        a = i * 360 / teeth - 90
        pts = [(a - 13, r_root), (a - 7.5, r_tip), (a + 7.5, r_tip), (a + 13, r_root)]
        for j, (ang, r) in enumerate(pts):
            x = cx + r * math.cos(math.radians(ang))
            y = cy + r * math.sin(math.radians(ang))
            d += (f"M{x:.2f} {y:.2f}" if (i == 0 and j == 0) else f"L{x:.2f} {y:.2f}")
        na = (i + 1) * 360 / teeth - 90 - 13
        x = cx + r_root * math.cos(math.radians(na))
        y = cy + r_root * math.sin(math.radians(na))
        d += f"A{r_root} {r_root} 0 0 1 {x:.2f} {y:.2f}"
    d += "Z"
    return (mask(f"{p}m", cut(u_path(12, 8.6, 2.9, 3.0), 2.5))
            + f'<path d="{d}" stroke="currentColor" stroke-width="1" stroke-linejoin="round" '
              f'mask="url(#{p}m)"/>')


def g_map(p):
    """Unimap – tri-fold map (zig-zag edges) with ∪ on the centre panel."""
    d = "M3 5.5L8 3.5L16 5.5L21 3.5V18.5L16 20.5L8 18.5L3 20.5Z"
    return (mask(f"{p}m",
                 cut("M8 1V23", 1.3, "butt"), cut("M16 1V23", 1.3, "butt"),
                 cut(u_path(12, 8.2, 1.9, 3.2), 1.8))
            + f'<path d="{d}" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" '
              f'mask="url(#{p}m)"/>')


def g_papers(p):
    """Unipapers – fanned stack of papers; front sheet carries ∪ + text lines."""
    sheet = 'x="7.5" y="3.5" width="9" height="16.5" rx="1.5"'
    front = f'<rect {sheet}/>'
    halo = f'<rect {sheet} fill="#000" stroke="#000" stroke-width="2.6"/>'
    back = (f'<g mask="url(#{p}b)">'
            f'<rect {sheet} transform="rotate(-21 12 20)"/>'
            f'<rect {sheet} transform="rotate(21 12 20)"/></g>')
    return (mask(f"{p}b", halo)
            + mask(f"{p}f", cut(u_path(12, 7.2, 1.9, 2.2), 1.7),
                   cut("M9.6 14.6H14.4", 1.3), cut("M9.6 17.2H13", 1.3))
            + back + f'<g mask="url(#{p}f)">{front}</g>')


def g_doc(p):
    """Unidoc – page with dog-ear + pencil (writing / editing)."""
    page = "M4.5 2.5H13.5L19 8V21.5H4.5Z"
    pencil_local = ('<path d="M0 0L3.2 -1.9V1.9Z"/>'
                    '<rect x="3.9" y="-1.9" width="8.6" height="3.8" rx="0.9"/>')
    pencil_halo = ('<g fill="#000" stroke="#000" stroke-width="2.6" stroke-linejoin="round">'
                   '<path d="M0 0L3.2 -1.9V1.9Z"/>'
                   '<rect x="3.2" y="-1.9" width="9.3" height="3.8" rx="0.9"/></g>')
    tr = 'transform="translate(12.2 21.2) rotate(-45)"'
    return (mask(f"{p}m",
                 cut("M13.5 1.5V8H20", 1.3, "butt"),
                 cut(u_path(9.6, 8.6, 2.0, 2.6), 1.8),
                 f'<g {tr}>{pencil_halo}</g>')
            + f'<path d="{page}" stroke="currentColor" stroke-width="1" stroke-linejoin="round" '
              f'mask="url(#{p}m)"/>'
            + f'<g {tr}>{pencil_local}</g>')


def g_agents(p):
    """Uniagents – robot head with antenna; the ∪ is its smile."""
    return (mask(f"{p}m",
                 '<circle cx="8.9" cy="12.8" r="1.7" fill="#000"/>',
                 '<circle cx="15.1" cy="12.8" r="1.7" fill="#000"/>',
                 cut(u_path(12, 15.7, 2.3, 0.3), 1.7))
            + f'<g mask="url(#{p}m)">'
              '<rect x="4" y="8" width="16" height="12.8" rx="4"/>'
              '<rect x="1.6" y="11.6" width="3.4" height="5.6" rx="1.3"/>'
              '<rect x="19" y="11.6" width="3.4" height="5.6" rx="1.3"/>'
              '<rect x="11.15" y="4.5" width="1.7" height="4.5"/>'
              '<circle cx="12" cy="3.7" r="2.1"/></g>')


def g_dataset(p):
    """Unidataset – database cylinder; the band separators are ∪-curves."""
    body = "M4 5.5A8 3 0 0 1 20 5.5V18.5A8 3 0 0 1 4 18.5Z"
    arc = lambda y: f"M2 {y}H4A8 3 0 0 0 20 {y}H22"
    return (mask(f"{p}m", cut(arc(5.5), 1.4, "butt"), cut(arc(10), 1.4, "butt"),
                 cut(arc(14.4), 1.4, "butt"))
            + f'<path d="{body}" mask="url(#{p}m)"/>')


ICONS = [
    # name, glyph, gradient (top-left -> bottom-right), short role
    ("union",      g_union,   ("#6366F1", "#A855F7"), "扩展包 · 协同"),
    ("uniengine",  g_engine,  ("#475569", "#0F172A"), "核心引擎"),
    ("unimap",     g_map,     ("#34D399", "#0D9488"), "地图 / 知识图谱"),
    ("unipapers",  g_papers,  ("#FBBF24", "#EA580C"), "文献"),
    ("unidoc",     g_doc,     ("#60A5FA", "#2563EB"), "文档写作"),
    ("uniagents",  g_agents,  ("#F472B6", "#9333EA"), "智能体"),
    ("unidataset", g_dataset, ("#22D3EE", "#0369A1"), "数据集"),
]


def mono_svg(name, glyph):
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" '
            f'fill="currentColor" color="currentColor">{glyph(name + "-")}</svg>\n')


def tile_svg(name, glyph, grad):
    a, b = grad
    p = name + "-t-"
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">'
        f'<defs><linearGradient id="{p}g" x1="0" y1="0" x2="1" y2="1">'
        f'<stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient>'
        f'<linearGradient id="{p}h" x1="0" y1="0" x2="0" y2="1">'
        '<stop offset="0" stop-color="#fff" stop-opacity=".22"/>'
        '<stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>'
        f'<rect width="128" height="128" rx="28" fill="url(#{p}g)"/>'
        f'<rect width="128" height="128" rx="28" fill="url(#{p}h)"/>'
        f'<g transform="translate(22 22) scale(3.5)" fill="#fff" color="#fff">{glyph(p)}</g>'
        '</svg>\n')


def preview(icons):
    def row(title, cells):
        return f'<tr><th>{title}</th>{"".join(f"<td>{c}</td>" for c in cells)}</tr>'

    heads = "".join(f'<th class="h">{n}<br><small>{r}</small></th>' for n, _, _, r in icons)
    tiles = [tile_svg(n, g, c) for n, g, c, _ in icons]
    mono = lambda n, g, px, cls="": (f'<span class="m {cls}" style="width:{px}px;height:{px}px">'
                                    f'{mono_svg(n + str(px) + cls, g)}</span>')
    rows = [
        row("App tile 128", tiles),
        row("App tile 32", [f'<img width="32" src="tile/{n}.svg">' for n, *_ in icons]),
        row("Silhouette 64", [mono(n, g, 64, "sil") for n, g, *_ in icons]),
        row("Blur test", [mono(n, g, 64, "blur") for n, g, *_ in icons]),
        row("Activity bar 24 (dark)", [mono(n, g, 24, "dark") for n, g, *_ in icons]),
        row("16 px (light)", [mono(n, g, 16, "light") for n, g, *_ in icons]),
    ]
    return f"""<!doctype html><meta charset="utf-8"><title>Union icon set</title>
<style>
body{{font-family:-apple-system,system-ui,sans-serif;background:#f4f4f5;margin:24px;color:#18181b}}
table{{border-collapse:separate;border-spacing:10px 6px}}
th{{font-size:12px;text-align:right;color:#52525b;font-weight:500;white-space:nowrap}}
th.h{{text-align:center;color:#18181b;font-size:13px;font-weight:600}}
th.h small{{font-weight:400;color:#71717a}}
td{{text-align:center;vertical-align:middle;min-width:132px}}
.m{{display:inline-block}} .m svg{{width:100%;height:100%;display:block}}
.sil{{color:#000}} .blur{{color:#000;filter:blur(2.2px)}}
.dark{{color:#cccccc;background:#181818;padding:12px;border-radius:6px}}
.light{{color:#424242;background:#fff;padding:8px;border-radius:4px}}
</style>
<h2>Union · icon system</h2>
<table><tr><th></th>{heads}</tr>{"".join(rows)}</table>"""


def main():
    os.makedirs(os.path.join(OUT, "mono"), exist_ok=True)
    os.makedirs(os.path.join(OUT, "tile"), exist_ok=True)
    for name, glyph, grad, _ in ICONS:
        with open(os.path.join(OUT, "mono", f"{name}.svg"), "w") as f:
            f.write(mono_svg(name, glyph))
        with open(os.path.join(OUT, "tile", f"{name}.svg"), "w") as f:
            f.write(tile_svg(name, glyph, grad))
    with open(os.path.join(OUT, "preview.html"), "w") as f:
        f.write(preview(ICONS))
    print("wrote", OUT)


if __name__ == "__main__":
    main()
