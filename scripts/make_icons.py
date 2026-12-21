#!/usr/bin/env python3
"""Generate Edge Finder PWA icons (no external assets)."""
import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent.parent / "icons"
OUT.mkdir(parents=True, exist_ok=True)
S = 1024


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def rgb(hexstr):
    h = hexstr.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def ring_arc(draw, cx, cy, r, width, c1, c2, segments=72):
    """Approximate a gradient ring with short arcs."""
    for i in range(segments):
        a0 = 360.0 * i / segments
        a1 = 360.0 * (i + 1) / segments + 0.6
        col = lerp(c1, c2, i / (segments - 1))
        draw.arc([cx - r, cy - r, cx + r, cy + r], start=a0, end=a1, fill=col + (255,), width=width)


def make_icon(maskable=False):
    img = Image.new("RGB", (S, S), "#050b13")
    px = img.load()
    c_top = (10, 24, 36)
    c_bot = (4, 8, 14)
    for y in range(S):
        t = y / (S - 1)
        row = lerp(c_top, c_bot, t)
        for x in range(S):
            # soft radial glow behind the target, top-left biased
            gx, gy = S * 0.42, S * 0.36
            dist = math.hypot(x - gx, y - gy) / (S * 0.62)
            glow = max(0.0, 1.0 - dist) ** 2 * 0.40
            px[x, y] = lerp(row, (16, 78, 84), glow)

    k = 0.78 if maskable else 1.0
    cx, cy = S * 0.5, S * 0.5

    def P(dx, dy):
        return (cx + dx * S * k, cy + dy * S * k)

    # faint concentric grid rings for a "scanner" feel
    d = ImageDraw.Draw(img, "RGBA")
    for rr, alpha in [(0.40, 28), (0.46, 16)]:
        d.ellipse([P(-rr, -rr)[0], P(-rr, -rr)[1], P(rr, rr)[0], P(rr, rr)[1]],
                  outline=(120, 220, 205, alpha), width=max(2, int(S * 0.004)))

    # glow behind target ring
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([P(-0.33, -0.33)[0], P(-0.33, -0.33)[1], P(0.33, 0.33)[0], P(0.33, 0.33)[1]],
               fill=(52, 211, 153, 46))
    glow = glow.filter(ImageFilter.GaussianBlur(70))
    img = Image.alpha_composite(img.convert("RGBA"), glow)
    d = ImageDraw.Draw(img, "RGBA")

    # target rings, gradient cyan -> emerald
    c_cyan = rgb("#22d3ee")
    c_mint = rgb("#34d399")
    ring_arc(d, cx, cy, 0.285 * S * k, int(0.048 * S * k), c_cyan, c_mint)
    ring_arc(d, cx, cy, 0.165 * S * k, int(0.032 * S * k), c_mint, c_cyan)

    # subtle dark gap rings to keep the target crisp
    for rr in (0.225, 0.105):
        d.ellipse([P(-rr, -rr)[0], P(-rr, -rr)[1], P(rr, rr)[0], P(rr, rr)[1]],
                  outline=(5, 12, 20, 255), width=int(0.012 * S * k))

    # bullseye dot
    dot_r = 0.048 * S * k
    d.ellipse([cx - dot_r, cy - dot_r, cx + dot_r, cy + dot_r], fill=(236, 254, 255, 255))

    # rising arrow (edge) from lower-left through the bullseye to upper-right
    arrow_col = (240, 253, 250, 255)
    shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    w = int(0.044 * S * k)
    p0, p1 = P(-0.24, 0.225), P(0.235, -0.235)
    sd.line([p0, p1], fill=(0, 0, 0, 130), width=w)
    shadow = shadow.filter(ImageFilter.GaussianBlur(18))
    img = Image.alpha_composite(img, shadow)
    d = ImageDraw.Draw(img, "RGBA")

    # arrow shaft with a rounded end cap
    d.line([p0, p1], fill=arrow_col, width=w)
    cap = w / 2
    d.ellipse([p0[0] - cap, p0[1] - cap, p0[0] + cap, p0[1] + cap], fill=arrow_col)

    # arrowhead at p1
    dx, dy = p1[0] - p0[0], p1[1] - p0[1]
    L = math.hypot(dx, dy)
    ux, uy = dx / L, dy / L
    nx, ny = -uy, ux
    tip = (p1[0] + ux * 0.075 * S * k, p1[1] + uy * 0.075 * S * k)
    base_c = (p1[0] - ux * 0.028 * S * k, p1[1] - uy * 0.028 * S * k)
    half = 0.088 * S * k
    left = (base_c[0] + nx * half, base_c[1] + ny * half)
    right = (base_c[0] - nx * half, base_c[1] - ny * half)
    d.polygon([tip, left, right], fill=arrow_col)

    # tiny bright tip highlight
    d.ellipse([cx - dot_r * 0.55, cy - dot_r * 0.55, cx + dot_r * 0.55, cy + dot_r * 0.55], fill=(255, 255, 255, 255))

    return img.convert("RGB")


def main():
    base = make_icon(False)
    mask = make_icon(True)
    for size, name in [(192, "icon-192.png"), (512, "icon-512.png"), (1024, "icon-1024.png")]:
        base.resize((size, size), Image.LANCZOS).save(OUT / name, optimize=True)
    mask.resize((512, 512), Image.LANCZOS).save(OUT / "icon-maskable-512.png", optimize=True)
    print("wrote icons to", OUT)


if __name__ == "__main__":
    main()
