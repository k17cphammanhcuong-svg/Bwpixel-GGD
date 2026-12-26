#!/usr/bin/env python3
"""Generate crisp 48x32 PixelSpecs (codeart2d.pixelspec.v1) for Good & Evil Wolf action sheets.

Each wolf produces TWO validated PixelSpecs:
  - <wolf>_body.pixelspec.json  (outline: solid 1px dark — passes outline_gaps=0, l_corners<=10)
  - <wolf>_fx.pixelspec.json    (outline: none — un-outlined glowing magic, sparks, stars, hearts)

Rows (fixed PROJECT.md contract, 4 frames each):
  Row 0: sit      (4 frames)
  Row 1: run      (4 frames)
  Row 2: cast     (4 frames)
  Row 3: slapped  (4 frames)
  Row 4: petted   (4 frames)

Rendered through agent-sprite-forge render_pixelspec.py and assembled 4x nearest-neighbor
into 768x640 (4x5 grid, cell 192x128) lossless WebP sheets.

Provenance: code-drawn via agent-sprite-forge codeart2d (no image model).
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Iterable

OUT_SRC = Path("/tmp/bw-art-pack/source/wolves")
W, H = 48, 32

GOOD_PALETTE = {
    "k": "#131c42",  # deep navy-slate outline
    "s": "#526188",  # deep fur shadow / far legs
    "m": "#7c93c3",  # mid ice-blue fur
    "l": "#aec8ed",  # light sky-silver fur
    "w": "#daf0fe",  # main snow-white fur
    "W": "#f5ffff",  # brightest snow highlight
    "p": "#c6daf4",  # inner ear / chest ruff shadow
    "n": "#253052",  # nose / dark paw pad
    "e": "#30d6f2",  # bright cyan eye
    "E": "#b4fbff",  # bright eye/magic glint
    "c": "#4be6f4",  # cyan spell ring
    "g": "#f4c44e",  # gold rune / star
    "G": "#fff09c",  # bright gold flash
    "h": "#ff5d8f",  # heart / rosy blush / tongue
    "H": "#ffb8cf",  # heart highlight
    "t": "#d4e6ff",  # pale breath / motion arc
}

EVIL_PALETTE = {
    "k": "#090915",  # obsidian outline
    "s": "#181b2c",  # deep shadow / far legs
    "m": "#272b42",  # charcoal-slate fur
    "l": "#3b425e",  # ash-slate mid fur
    "w": "#565f80",  # slate-steel highlight fur
    "W": "#7882a8",  # sharp rim highlight on spikes
    "d": "#1a111f",  # obsidian horns / claws
    "n": "#0d0b16",  # black nose / mouth
    "r": "#9e141e",  # deep crimson scar / dark flame
    "R": "#eb2626",  # bright crimson eye / slash / ember
    "o": "#ff7a18",  # ember-orange flame
    "O": "#ffcf40",  # hot gold ember core
    "y": "#fff2a8",  # white-hot slap core
    "f": "#5c1b30",  # dark shadow smoke
    "t": "#cf3848",  # snarl tongue / fang contrast
    "q": "#edf0fa",  # sharp white fang glint
}


class Grid:
    """Minimal integer pixel-grid painter for 48x32 PixelSpecs."""

    def __init__(self, w: int = W, h: int = H) -> None:
        self.w = w
        self.h = h
        self.px = [["." for _ in range(w)] for _ in range(h)]

    def put(self, x: int | float, y: int | float, ch: str) -> None:
        ix, iy = int(round(x)), int(round(y))
        if 0 <= ix < self.w and 0 <= iy < self.h:
            self.px[iy][ix] = ch

    def get(self, x: int, y: int) -> str:
        if 0 <= x < self.w and 0 <= y < self.h:
            return self.px[y][x]
        return "."

    def rect(self, x0: int, y0: int, x1: int, y1: int, ch: str) -> None:
        for y in range(min(y0, y1), max(y0, y1) + 1):
            for x in range(min(x0, x1), max(x0, x1) + 1):
                self.put(x, y, ch)

    def ellipse(self, cx: float, cy: float, rx: float, ry: float, ch: str, fill_if_empty: bool = False) -> None:
        if rx <= 0 or ry <= 0:
            self.put(cx, cy, ch)
            return
        for y in range(int(math.floor(cy - ry)) - 1, int(math.ceil(cy + ry)) + 2):
            for x in range(int(math.floor(cx - rx)) - 1, int(math.ceil(cx + rx)) + 2):
                if ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1.0:
                    if not fill_if_empty or self.get(x, y) == ".":
                        self.put(x, y, ch)

    def line(self, x0: int | float, y0: int | float, x1: int | float, y1: int | float, ch: str, thick: int = 1) -> None:
        ix0, iy0 = int(round(x0)), int(round(y0))
        ix1, iy1 = int(round(x1)), int(round(y1))
        dx = abs(ix1 - ix0)
        dy = abs(iy1 - iy0)
        sx = 1 if ix0 < ix1 else -1
        sy = 1 if iy0 < iy1 else -1
        err = dx - dy
        x, y = ix0, iy0
        while True:
            if thick <= 1:
                self.put(x, y, ch)
            elif thick == 2:
                self.put(x, y, ch)
                self.put(x + 1, y, ch)
                self.put(x, y + 1, ch)
            else:
                self.ellipse(x, y, thick * 0.5, thick * 0.5, ch)
            if x == ix1 and y == iy1:
                break
            e2 = 2 * err
            if e2 > -dy:
                err -= dy
                x += sx
            if e2 < dx:
                err += dx
                y += sy

    def poly(self, pts: Iterable[tuple[float, float]], ch: str) -> None:
        pts_l = list(pts)
        if len(pts_l) < 3:
            return
        ys = [p[1] for p in pts_l]
        y_min = max(0, int(math.floor(min(ys))))
        y_max = min(self.h - 1, int(math.ceil(max(ys))))
        for y in range(y_min, y_max + 1):
            yf = y + 0.01
            xs = []
            for i in range(len(pts_l)):
                x1, y1 = pts_l[i]
                x2, y2 = pts_l[(i + 1) % len(pts_l)]
                if (y1 <= yf < y2) or (y2 <= yf < y1):
                    t = (yf - y1) / (y2 - y1)
                    xs.append(x1 + t * (x2 - x1))
            xs.sort()
            for j in range(0, len(xs) - 1, 2):
                xa = max(0, int(math.ceil(xs[j] - 0.15)))
                xb = min(self.w - 1, int(math.floor(xs[j + 1] + 0.15)))
                for x in range(xa, xb + 1):
                    self.put(x, y, ch)

    def quad(self, p0: tuple[float, float], p1: tuple[float, float], p2: tuple[float, float], ch: str, thick: int = 1, steps: int = 24) -> None:
        prev = p0
        for i in range(1, steps + 1):
            t = i / steps
            mt = 1.0 - t
            x = mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0]
            y = mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1]
            self.line(prev[0], prev[1], x, y, ch, thick=thick)
            prev = (x, y)

    def clamp_outline_margin(self) -> None:
        """Keep 1px transparent border around entire 48x32 canvas so solid outline never clips."""
        for x in range(self.w):
            self.px[0][x] = "."
            self.px[self.h - 1][x] = "."
        for y in range(self.h):
            self.px[y][0] = "."
            self.px[y][self.w - 1] = "."

    def stamp_rows(self, x: int, y: int, rows: list[str]) -> None:
        for dy, r in enumerate(rows):
            for dx, ch in enumerate(r):
                if ch not in (".", " "):
                    self.put(x + dx, y + dy, ch)

    def shade_top_bottom(self, hi_map: dict[str, str], lo_map: dict[str, str]) -> None:
        """Automatic light-from-top shading pass on silhouette pixels for crisp pixel volume."""
        snap = [r[:] for r in self.px]
        for y in range(1, self.h - 1):
            for x in range(1, self.w - 1):
                ch = snap[y][x]
                if ch == ".":
                    continue
                if ch in hi_map and snap[y - 1][x] == ".":
                    self.px[y][x] = hi_map[ch]
                elif ch in lo_map and snap[y + 1][x] == ".":
                    self.px[y][x] = lo_map[ch]

    def rows(self) -> list[str]:
        return ["".join(r) for r in self.px]


def draw_heart(fx: Grid, x: int, y: int, c_main: str, c_hi: str, small: bool = False) -> None:
    if small:
        fx.stamp_rows(x, y, [
            f".{c_main}.{c_main}.",
            f"{c_hi}{c_main}{c_main}{c_main}{c_main}",
            f".{c_main}{c_main}{c_main}.",
            f"..{c_main}..",
        ])
    else:
        fx.stamp_rows(x, y, [
            f".{c_main}{c_main}.{c_main}{c_main}.",
            f"{c_main}{c_hi}{c_main}{c_main}{c_main}{c_main}{c_main}",
            f"{c_main}{c_main}{c_main}{c_main}{c_main}{c_main}{c_main}",
            f".{c_main}{c_main}{c_main}{c_main}{c_main}.",
            f"..{c_main}{c_main}{c_main}..",
            f"...{c_main}...",
        ])


def draw_star(fx: Grid, cx: int, cy: int, c_main: str, c_core: str | None = None, size: int = 1) -> None:
    if size == 1:
        fx.put(cx, cy - 1, c_main)
        fx.put(cx, cy + 1, c_main)
        fx.put(cx - 1, cy, c_main)
        fx.put(cx + 1, cy, c_main)
        fx.put(cx, cy, c_core or c_main)
    else:
        for d in (-2, -1, 1, 2):
            fx.put(cx + d, cy, c_main)
            fx.put(cx, cy + d, c_main)
        for dx, dy in ((-1, -1), (1, -1), (-1, 1), (1, 1)):
            fx.put(cx + dx, cy + dy, c_main)
        fx.put(cx, cy, c_core or c_main)


def draw_slap_burst(fx: Grid, cx: int, cy: int, c_outer: str, c_mid: str, c_core: str) -> None:
    # Crisp 4-diagonal + cardinal impact starburst
    rays = [
        (1, 0, 5), (-1, 0, 4), (0, -1, 4), (0, 1, 4),
        (1, -1, 4), (-1, -1, 3), (1, 1, 3), (-1, 1, 2),
    ]
    for dx, dy, length in rays:
        for k in range(1, length + 1):
            col = c_core if k == 1 else (c_mid if k <= length - 1 else c_outer)
            fx.put(cx + dx * k, cy + dy * k, col)
    fx.put(cx, cy, c_core)
    fx.put(cx + 1, cy, c_core)
    fx.put(cx, cy - 1, c_mid)


def draw_good_paw(g: Grid, x: int, y: int, col: str, pad: str = "n") -> None:
    g.rect(x, y, x + 2, y, col)
    g.put(x + 2, y - 1, col)
    g.put(x + 2, y, pad if y == 29 else col)


def draw_evil_paw(g: Grid, x: int, y: int, col: str) -> None:
    g.rect(x, y, x + 2, y, col)
    g.put(x + 3, y, "d")  # sharp claw tip!


def ensure_min_outline_lcorners(body: Grid) -> None:
    """Keep silhouettes compact and 4-connected cleanly (remove isolated 1px noise inside body)."""
    snap = [r[:] for r in body.px]
    for y in range(1, H - 1):
        for x in range(1, W - 1):
            if snap[y][x] != ".":
                n4 = sum(snap[y + dy][x + dx] != "." for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)))
                if n4 == 0:
                    body.px[y][x] = "."


def enforce_grounded_row(body: Grid, target_y: int = 29) -> None:
    """Shift body vertically if needed so lowest paw pixel lands exactly on target_y (29 -> outline at 30)."""
    ys = [y for y in range(H) for x in range(W) if body.px[y][x] != "."]
    if not ys:
        return
    dy = target_y - max(ys)
    if dy == 0:
        return
    new_px = [["." for _ in range(W)] for _ in range(H)]
    for y in range(H):
        ny = y + dy
        if 1 <= ny < H - 1:
            for x in range(W):
                new_px[ny][x] = body.px[y][x]
    body.px = new_px


def build_good_wolf_frames() -> tuple[list[dict], list[dict]]:
    body_frames: list[dict] = []
    fx_frames: list[dict] = []

    def new_pair() -> tuple[Grid, Grid]:
        return Grid(), Grid()

    def finalize_good(name: str, b: Grid, fx: Grid, ground: bool = True) -> None:
        b.shade_top_bottom({"w": "W", "l": "w", "m": "l"}, {"w": "l", "l": "m", "m": "s"})
        b.clamp_outline_margin()
        ensure_min_outline_lcorners(b)
        if ground:
            enforce_grounded_row(b, 29)
        body_frames.append({"name": name, "layers": {"body": {"rows": b.rows()}}})
        fx_frames.append({"name": name, "layers": {"fx": {"rows": fx.rows()}}})

    def draw_good_head(
        b: Grid,
        hx: int,
        hy: int,
        *,
        tilt: int = 0,
        eye: str = "open",
        ear_back: int = 0,
        mouth: str = "closed",
        blush: bool = False,
        gold_swirl: bool = True,
    ) -> None:
        # Far ear
        b.poly([(hx - 3 - ear_back, hy - 5), (hx - 5 - ear_back, hy - 9 + ear_back), (hx - 1, hy - 6)], "m")
        b.poly([(hx - 2 - ear_back, hy - 5), (hx - 4 - ear_back, hy - 7 + ear_back), (hx - 1, hy - 5)], "p")
        # Cranium (rounded plush snow wolf)
        b.ellipse(hx, hy - 1 + tilt, 5.2, 4.4, "w")
        b.ellipse(hx - 2, hy + tilt, 3.0, 3.2, "l")
        # Cheek fluff tufts
        b.poly([(hx - 5, hy - 1 + tilt), (hx - 7, hy + 1 + tilt), (hx - 4, hy + 3 + tilt)], "W")
        b.poly([(hx - 4, hy + 1 + tilt), (hx - 6, hy + 3 + tilt), (hx - 2, hy + 4 + tilt)], "w")
        # Snout / muzzle
        b.poly([(hx + 2, hy - 3 + tilt), (hx + 8, hy - 1 + tilt), (hx + 9, hy + 1 + tilt), (hx + 3, hy + 3 + tilt)], "W")
        b.ellipse(hx + 5, hy + 1 + tilt, 3.2, 1.8, "w")
        # Nose
        b.rect(hx + 8, hy - 1 + tilt, hx + 9, hy + tilt, "n")
        # Near ear
        b.poly([(hx - 1 - ear_back, hy - 4 + tilt), (hx - 2 - ear_back * 2, hy - 10 + ear_back), (hx + 2 - ear_back, hy - 5 + tilt)], "W")
        b.poly([(hx, hy - 5 + tilt), (hx - 1 - ear_back * 2, hy - 8 + ear_back), (hx + 1 - ear_back, hy - 5 + tilt)], "p")
        # Gold forehead swirl accent (matches wolf_good.png!)
        if gold_swirl:
            b.put(hx + 1, hy - 4 + tilt, "g")
            b.put(hx + 2, hy - 3 + tilt, "g")
        # Eye expressions
        ex, ey = hx + 2, hy - 1 + tilt
        if eye == "open":
            b.put(ex, ey, "k")
            b.put(ex + 1, ey, "e")
            b.put(ex + 2, ey, "e")
            b.put(ex + 1, ey - 1, "E")
        elif eye == "blink":
            b.line(ex, ey, ex + 2, ey, "k")
        elif eye == "happy":
            b.put(ex, ey, "k")
            b.put(ex + 1, ey - 1, "k")
            b.put(ex + 2, ey, "k")
        elif eye == "shock":
            b.rect(ex, ey - 1, ex + 2, ey + 1, "E")
            b.put(ex + 1, ey, "k")
        elif eye == "dazed":
            b.put(ex, ey - 1, "k")
            b.put(ex + 2, ey + 1, "k")
            b.put(ex + 1, ey, "e")
            b.put(ex, ey + 1, "k")
        elif eye == "side":
            b.put(ex, ey, "k")
            b.put(ex + 1, ey, "e")
            b.put(ex, ey - 1, "E")
        # Rosy cheek blush
        if blush:
            b.put(ex, ey + 2, "h")
            b.put(ex + 1, ey + 2, "H")
        # Mouth
        if mouth == "smile":
            b.line(hx + 5, hy + 2 + tilt, hx + 8, hy + 1 + tilt, "n")
        elif mouth == "pant":
            b.line(hx + 5, hy + 2 + tilt, hx + 8, hy + 2 + tilt, "n")
            b.poly([(hx + 6, hy + 2 + tilt), (hx + 8, hy + 2 + tilt), (hx + 7, hy + 4 + tilt)], "h")
        elif mouth == "howl":
            b.poly([(hx + 5, hy + 1 + tilt), (hx + 9, hy - 1 + tilt), (hx + 8, hy + 3 + tilt)], "n")
            b.put(hx + 6, hy + 1 + tilt, "W")
        elif mouth == "shock":
            b.rect(hx + 5, hy + 1 + tilt, hx + 7, hy + 2 + tilt, "n")
            b.put(hx + 6, hy + 1 + tilt, "h")

    def draw_good_tail(b: Grid, p0: tuple[float, float], p1: tuple[float, float], p2: tuple[float, float]) -> None:
        b.quad(p0, p1, p2, "m", thick=3)
        b.quad((p0[0], p0[1] - 1), (p1[0], p1[1] - 1), (p2[0], p2[1] - 1), "w", thick=2)
        b.ellipse(p2[0], p2[1], 2.2, 2.0, "W")

    def draw_sit_pose(breath: int, eye: str, ear_back: int, tail_dy: int, tail_dx: int = 0) -> tuple[Grid, Grid]:
        b, fx = new_pair()
        # Fluffy curling tail behind
        draw_good_tail(b, (18, 25), (10 + tail_dx, 24 + tail_dy), (9 + tail_dx, 17 + tail_dy))
        # Far hind leg tucked
        b.ellipse(20, 26, 3.6, 3.6, "s")
        # Far front leg
        b.line(28, 20, 28, 28, "s", thick=2)
        draw_good_paw(b, 27, 29, "s")
        # Upright torso
        b.poly([(16, 25), (19, 17 - breath), (27, 15 - breath), (29, 22), (24, 27)], "w")
        b.ellipse(21, 23, 5.2, 4.8, "l")
        # Fluffy chest mane ruff
        b.poly([(24, 13 - breath), (30, 15 - breath), (31, 20 - breath), (26, 22 - breath), (23, 18 - breath)], "W")
        b.put(31, 17 - breath, "W")
        b.put(30, 19 - breath, "w")
        # Near hind haunch
        b.ellipse(19, 26, 3.8, 3.6, "w")
        b.ellipse(18, 26, 2.2, 2.4, "l")
        draw_good_paw(b, 18, 29, "w")
        # Near front leg straight down
        b.line(26, 20 - breath, 26, 28, "w", thick=2)
        b.line(25, 21 - breath, 25, 27, "l", thick=1)
        draw_good_paw(b, 25, 29, "W")
        # Noble head
        draw_good_head(b, 26, 12 - breath, eye=eye, ear_back=ear_back, mouth="smile" if breath else "closed")
        return b, fx

    # --- ROW 0: sit (4 frames) ---
    b0, f0 = draw_sit_pose(0, "open", 0, 0)
    finalize_good("sit_0", b0, f0)
    b1, f1 = draw_sit_pose(1, "open", 0, -1, 1)
    f1.put(37, 12, "t")
    finalize_good("sit_1", b1, f1)
    b2, f2 = draw_sit_pose(1, "blink", 1, -2, 2)
    f2.put(22, 2, "t")
    finalize_good("sit_2", b2, f2)
    b3, f3 = draw_sit_pose(0, "open", 0, 1, -1)
    f3.put(8, 16, "t")
    finalize_good("sit_3", b3, f3)

    # --- ROW 1: run (4 unmistakable gallop phases) ---
    def draw_good_run_body(cx: int, cy: int, tilt: int, head_dy: int, tail_p1: tuple[int, int], tail_p2: tuple[int, int],
                           fl: tuple[int, int, int, int], fr: tuple[int, int, int, int],
                           bl: tuple[int, int, int, int], br: tuple[int, int, int, int]) -> Grid:
        b = Grid()
        # Flowing tail behind
        draw_good_tail(b, (cx - 8, cy - 1 - tilt), tail_p1, tail_p2)
        # Far legs (shaded s/m for unmistakable alternating gait!)
        b.line(bl[0], bl[1], bl[2], bl[3], "s", thick=2)
        draw_good_paw(b, bl[2] - 1, bl[3], "s")
        b.line(fl[0], fl[1], fl[2], fl[3], "s", thick=2)
        draw_good_paw(b, fl[2] - 1, fl[3], "s")
        # Torso with slight lean
        b.ellipse(cx, cy, 8.6, 3.8, "w")
        b.ellipse(cx - 1, cy + 2, 7.2, 2.0, "l")
        b.poly([(cx - 8, cy - 2 - tilt), (cx + 6, cy - 4 + tilt), (cx + 8, cy + 1), (cx - 6, cy + 3)], "w")
        # Noble mane ruff
        b.poly([(cx + 5, cy - 4 + tilt), (cx + 11, cy - 2 + tilt), (cx + 10, cy + 3), (cx + 4, cy + 3)], "W")
        # Near hind leg
        b.ellipse(cx - 6, cy + 1 - tilt, 3.2, 2.8, "w")
        b.line(br[0], br[1], br[2], br[3], "w", thick=2)
        draw_good_paw(b, br[2] - 1, br[3], "W")
        # Near front leg
        b.line(fr[0], fr[1], fr[2], fr[3], "w", thick=2)
        draw_good_paw(b, fr[2] - 1, fr[3], "W")
        # Dynamic head leaning forward
        draw_good_head(b, cx + 10, cy - 5 + tilt + head_dy, ear_back=1, eye="open", mouth="pant")
        return b

    # Phase 0: Gathered / Tuck (feet crossing under body)
    b = draw_good_run_body(
        22, 19, -1, 1, (10, 18), (5, 14),
        fl=(26, 22, 21, 29), fr=(28, 22, 24, 28),
        bl=(17, 22, 22, 28), br=(16, 21, 20, 29),
    )
    fx = Grid()
    fx.put(12, 28, "t"); fx.put(10, 27, "t")
    finalize_good("run_0", b, fx, ground=True)

    # Phase 1: Full Extension Push-Off (front way forward, back way behind!)
    b = draw_good_run_body(
        23, 19, 1, -1, (9, 18), (4, 17),
        fl=(29, 20, 39, 25), fr=(28, 21, 36, 27),
        bl=(15, 20, 7, 27), br=(16, 21, 9, 29),
    )
    fx = Grid()
    fx.put(5, 28, "t"); fx.put(4, 26, "W"); fx.put(6, 25, "t")
    finalize_good("run_1", b, fx, ground=True)

    # Phase 2: Airborne Bound (floating 2px off ground!)
    b = draw_good_run_body(
        23, 17, 1, -1, (10, 14), (4, 11),
        fl=(28, 19, 36, 23), fr=(29, 19, 38, 25),
        bl=(15, 19, 9, 24), br=(16, 18, 8, 22),
    )
    fx = Grid()
    fx.rect(14, 28, 18, 28, "t")
    fx.rect(25, 29, 30, 29, "t")
    fx.put(8, 26, "c")
    finalize_good("run_2", b, fx, ground=False)

    # Phase 3: Front-Strike Land (front paws plant solidly forward, back swings under!)
    b = draw_good_run_body(
        22, 18, 0, 1, (9, 14), (6, 9),
        fl=(27, 21, 32, 29), fr=(29, 20, 35, 29),
        bl=(15, 21, 18, 26), br=(15, 20, 14, 25),
    )
    fx = Grid()
    fx.put(37, 28, "t"); fx.put(38, 27, "t"); fx.put(29, 28, "t")
    finalize_good("run_3", b, fx, ground=True)

    # --- ROW 2: cast (4 frames — radiant cyan & gold spell) ---
    # cast_0: Low crouch charge
    b, fx = new_pair()
    draw_good_tail(b, (15, 24), (8, 22), (6, 18))
    b.line(16, 23, 14, 29, "s", thick=2); draw_good_paw(b, 13, 29, "s")
    b.line(27, 23, 29, 29, "s", thick=2); draw_good_paw(b, 28, 29, "s")
    b.ellipse(22, 23, 7.6, 3.8, "w")
    b.poly([(24, 19), (30, 20), (30, 25), (24, 26)], "W")
    b.ellipse(17, 23, 3.2, 3.0, "w")
    b.line(16, 24, 15, 29, "w", thick=2); draw_good_paw(b, 14, 29, "W")
    b.line(26, 24, 28, 29, "w", thick=2); draw_good_paw(b, 27, 29, "W")
    draw_good_head(b, 30, 19, tilt=1, eye="open", mouth="closed")
    fx.rect(14, 30, 34, 30, "c")
    fx.put(12, 26, "c"); fx.put(35, 24, "g"); fx.put(32, 27, "E"); fx.put(20, 27, "g")
    finalize_good("cast_0", b, fx)

    # cast_1: Rear up howling w/ cyan ring forming (1 logical px top headroom)
    b, fx = new_pair()
    draw_good_tail(b, (16, 25), (9, 26), (7, 21))
    b.ellipse(18, 25, 3.4, 3.4, "s")
    b.line(17, 26, 17, 28, "s", thick=2); draw_good_paw(b, 16, 29, "s")
    b.poly([(16, 24), (19, 14), (27, 13), (27, 22), (22, 27)], "w")
    # Solid neck bridge + fluffy ruff
    b.ellipse(23, 14, 4.6, 3.8, "w")
    b.poly([(22, 13), (28, 13), (29, 19), (24, 21)], "W")
    b.ellipse(19, 25, 3.5, 3.4, "w")
    b.line(19, 26, 19, 28, "w", thick=2); draw_good_paw(b, 18, 29, "W")
    # Raised casting front paws!
    b.line(26, 17, 33, 19, "w", thick=2); draw_good_paw(b, 32, 19, "W")
    b.line(25, 19, 31, 22, "s", thick=2)
    draw_good_head(b, 24, 11, tilt=-1, eye="open", ear_back=2, mouth="howl")
    # Spell ring forming
    fx.quad((10, 27), (24, 30), (38, 27), "c", thick=1)
    fx.quad((33, 13), (40, 18), (35, 25), "c", thick=1)
    draw_star(fx, 38, 13, "g", "G", 1)
    fx.put(12, 18, "E"); fx.put(14, 11, "g"); fx.put(31, 8, "c")
    finalize_good("cast_1", b, fx)

    # cast_2: Peak radiant cyan+gold spell ring & upward sparks! (1 logical px top headroom)
    b, fx = new_pair()
    draw_good_tail(b, (16, 25), (8, 24), (6, 17))
    b.ellipse(18, 25, 3.4, 3.4, "s")
    b.line(17, 26, 17, 28, "s", thick=2); draw_good_paw(b, 16, 29, "s")
    b.poly([(15, 24), (19, 13), (27, 12), (28, 22), (22, 27)], "W")
    # Thick connected neck column joining shoulders seamlessly to skull!
    b.ellipse(23, 12, 5.2, 4.4, "w")
    b.poly([(22, 12), (29, 12), (30, 18), (24, 20)], "W")
    b.ellipse(19, 25, 3.5, 3.4, "w")
    b.line(19, 26, 19, 28, "w", thick=2); draw_good_paw(b, 18, 29, "W")
    # Both paws lifted skyward calling radiant light!
    b.line(25, 16, 32, 13, "W", thick=2); draw_good_paw(b, 32, 13, "W")
    b.line(24, 18, 33, 18, "l", thick=2)
    draw_good_head(b, 23, 10, tilt=-1, eye="happy", ear_back=2, mouth="howl")
    # Tilted snout tip upward for unmistakable skyward howl!
    b.put(32, 8, "W"); b.put(33, 8, "n"); b.put(32, 7, "n")
    # Radiant full spell circle + golden spark pillars!
    fx.quad((6, 26), (24, 31), (42, 26), "g", thick=1)
    fx.quad((8, 25), (24, 29), (40, 25), "c", thick=1)
    fx.quad((6, 19), (7, 8), (15, 4), "c", thick=1)
    fx.quad((41, 20), (42, 9), (34, 4), "c", thick=1)
    draw_star(fx, 10, 10, "g", "G", 2)
    draw_star(fx, 39, 9, "c", "E", 2)
    draw_star(fx, 24, 2, "G", "E", 1)
    fx.put(13, 19, "G"); fx.put(36, 19, "G"); fx.put(17, 6, "E"); fx.put(31, 5, "g")
    fx.put(4, 16, "g"); fx.put(44, 15, "E")
    finalize_good("cast_2", b, fx)

    # cast_3: Calm settle w/ drifting sparkles
    b, fx = draw_sit_pose(0, "happy", 0, -1, 0)
    draw_star(fx, 36, 11, "c", "E", 1)
    fx.put(12, 11, "g"); fx.put(34, 20, "G"); fx.put(19, 4, "c"); fx.put(28, 28, "g")
    finalize_good("cast_3", b, fx)

    # --- ROW 3: slapped (4 frames — expressive slap recoil!) ---
    # slapped_0: Sharp recoil head-snap + bright white-gold slap starburst!
    b, fx = new_pair()
    draw_good_tail(b, (15, 25), (8, 27), (5, 24))
    b.ellipse(17, 25, 3.5, 3.5, "s")
    b.line(25, 22, 27, 29, "s", thick=2); draw_good_paw(b, 26, 29, "s")
    # Rounded organic torso & recoil-arched neck (NO boxy corner or floating head!)
    b.ellipse(21, 22, 5.8, 4.6, "w")
    b.ellipse(23, 18, 4.4, 3.6, "W")
    b.line(20, 19, 19, 12, "w", thick=5)
    b.ellipse(17, 25, 3.6, 3.5, "w")
    draw_good_paw(b, 16, 29, "w")
    b.line(24, 22, 24, 29, "w", thick=2); draw_good_paw(b, 23, 29, "W")
    # Head snapped sharply LEFT/BACK!
    draw_good_head(b, 19, 12, tilt=-1, eye="shock", ear_back=2, mouth="shock", blush=True)
    # Huge crisp white-gold slap starburst on right side of snout!
    draw_slap_burst(fx, 33, 12, "g", "G", "W")
    fx.put(39, 9, "G"); fx.put(38, 16, "g"); fx.put(30, 7, "E")
    finalize_good("slapped_0", b, fx)

    # slapped_1: Dazed tilted head + circling dizzy stars!
    b, fx = new_pair()
    draw_good_tail(b, (16, 25), (9, 27), (7, 25))
    b.ellipse(19, 26, 3.4, 3.3, "s")
    b.line(27, 22, 28, 29, "s", thick=2); draw_good_paw(b, 27, 29, "s")
    b.ellipse(21, 22, 5.6, 4.5, "w")
    b.ellipse(25, 19, 4.2, 3.6, "W")
    b.ellipse(18, 26, 3.6, 3.4, "w")
    draw_good_paw(b, 17, 29, "w")
    b.line(25, 22, 24, 29, "w", thick=2); draw_good_paw(b, 23, 29, "W")
    draw_good_head(b, 24, 15, tilt=1, eye="dazed", ear_back=2, mouth="shock", blush=True)
    # 3 dizzy yellow orbiting stars
    draw_star(fx, 18, 6, "g", "G", 1)
    draw_star(fx, 25, 4, "G", "W", 1)
    draw_star(fx, 32, 7, "g", "G", 1)
    fx.put(22, 5, "t"); fx.put(29, 5, "t")
    finalize_good("slapped_1", b, fx)

    # slapped_2: Vigorous head shake w/ curved shake arcs!
    b, fx = new_pair()
    draw_good_tail(b, (16, 25), (9, 24), (6, 20))
    b.ellipse(19, 25, 3.4, 3.4, "s")
    b.line(27, 22, 28, 29, "s", thick=2); draw_good_paw(b, 27, 29, "s")
    b.ellipse(22, 22, 5.6, 4.5, "w")
    b.ellipse(26, 18, 4.4, 3.6, "W")
    b.ellipse(18, 25, 3.6, 3.5, "w")
    draw_good_paw(b, 17, 29, "w")
    b.line(25, 21, 25, 29, "w", thick=2); draw_good_paw(b, 24, 29, "W")
    draw_good_head(b, 27, 14, tilt=0, eye="blink", ear_back=2, mouth="closed")
    # Shake motion arcs + droplets
    fx.quad((14, 9), (12, 13), (15, 17), "t", thick=1)
    fx.quad((38, 9), (41, 13), (38, 17), "t", thick=1)
    fx.put(15, 6, "E"); fx.put(37, 7, "E"); fx.put(11, 15, "t"); fx.put(41, 14, "t")
    finalize_good("slapped_2", b, fx)

    # slapped_3: Sheepish ear-droop recovery
    b, fx = draw_sit_pose(0, "side", 2, 1, -1)
    # Tiny sheepish sweatdrop
    fx.stamp_rows(35, 9, [".E.", "cEc", ".c."])
    finalize_good("slapped_3", b, fx)

    # --- ROW 4: petted (4 frames — happy head-pats & floating heart!) ---
    # petted_0: Happy lean-in w/ warm golden glow
    b, fx = draw_sit_pose(0, "happy", 1, -1, 1)
    fx.put(23, 3, "g"); fx.put(29, 3, "G"); fx.put(34, 8, "g")
    finalize_good("petted_0", b, fx)

    # petted_1: Blissful squint ^ ^ + rosy cheek + gentle wag up
    b, fx = new_pair()
    draw_good_tail(b, (18, 25), (12, 20), (12, 13))
    b.ellipse(20, 26, 3.6, 3.6, "s")
    b.line(28, 20, 28, 28, "s", thick=2); draw_good_paw(b, 27, 29, "s")
    b.poly([(16, 25), (19, 16), (28, 14), (30, 22), (24, 27)], "w")
    b.ellipse(21, 23, 5.2, 4.8, "l")
    b.poly([(24, 12), (31, 14), (32, 19), (26, 21)], "W")
    b.ellipse(19, 26, 3.8, 3.6, "w"); draw_good_paw(b, 18, 29, "w")
    b.line(27, 20, 27, 28, "w", thick=2); draw_good_paw(b, 26, 29, "W")
    draw_good_head(b, 28, 12, tilt=1, eye="happy", ear_back=1, mouth="smile", blush=True)
    draw_heart(fx, 18, 2, "h", "H", small=True)
    fx.put(35, 6, "G"); fx.put(11, 11, "t")
    finalize_good("petted_1", b, fx)

    # petted_2: Joyful pant + big floating pixel heart!
    b, fx = new_pair()
    draw_good_tail(b, (18, 25), (9, 21), (6, 13))
    b.ellipse(20, 26, 3.6, 3.6, "s")
    b.line(28, 19, 29, 28, "s", thick=2); draw_good_paw(b, 28, 29, "s")
    b.poly([(16, 25), (19, 15), (28, 13), (30, 21), (24, 27)], "w")
    b.ellipse(21, 23, 5.2, 4.8, "l")
    b.poly([(24, 11), (31, 13), (32, 18), (26, 20)], "W")
    b.ellipse(19, 26, 3.8, 3.6, "w"); draw_good_paw(b, 18, 29, "w")
    b.line(27, 19, 27, 28, "w", thick=2); draw_good_paw(b, 26, 29, "W")
    draw_good_head(b, 28, 10, tilt=-1, eye="happy", ear_back=1, mouth="pant", blush=True)
    draw_heart(fx, 33, 1, "h", "H", small=False)
    fx.put(14, 7, "G"); fx.put(41, 6, "G"); fx.put(8, 11, "t")
    finalize_good("petted_2", b, fx)

    # petted_3: Content smiling wag
    b, fx = new_pair()
    draw_good_tail(b, (18, 25), (11, 22), (8, 15))
    b.ellipse(20, 26, 3.6, 3.6, "s")
    b.line(28, 20, 28, 28, "s", thick=2); draw_good_paw(b, 27, 29, "s")
    b.poly([(16, 25), (19, 17), (27, 15), (29, 22), (24, 27)], "w")
    b.ellipse(21, 23, 5.2, 4.8, "l")
    b.poly([(24, 13), (30, 15), (31, 20), (26, 22)], "W")
    b.ellipse(19, 26, 3.8, 3.6, "w"); draw_good_paw(b, 18, 29, "w")
    b.line(26, 20, 26, 28, "w", thick=2); draw_good_paw(b, 25, 29, "W")
    draw_good_head(b, 27, 12, tilt=0, eye="happy", ear_back=0, mouth="smile", blush=True)
    draw_heart(fx, 35, 1, "h", "H", small=True)
    fx.put(12, 16, "t")
    finalize_good("petted_3", b, fx)

    return body_frames, fx_frames


def build_evil_wolf_frames() -> tuple[list[dict], list[dict]]:
    body_frames: list[dict] = []
    fx_frames: list[dict] = []

    def new_pair() -> tuple[Grid, Grid]:
        return Grid(), Grid()

    def finalize_evil(name: str, b: Grid, fx: Grid, ground: bool = True) -> None:
        b.shade_top_bottom({"w": "W", "l": "w", "m": "l"}, {"w": "l", "l": "m", "m": "s"})
        b.clamp_outline_margin()
        ensure_min_outline_lcorners(b)
        if ground:
            enforce_grounded_row(b, 29)
        body_frames.append({"name": name, "layers": {"body": {"rows": b.rows()}}})
        fx_frames.append({"name": name, "layers": {"fx": {"rows": fx.rows()}}})

    def draw_evil_head(
        b: Grid,
        hx: int,
        hy: int,
        *,
        tilt: int = 0,
        eye: str = "glare",
        ear_back: int = 0,
        mouth: str = "snarl",
        horn_low: int = 0,
    ) -> None:
        # Swept-back obsidian horn nubs (DISTINCT from Good Wolf!)
        b.poly([(hx - 2, hy - 5 + tilt), (hx - 7, hy - 9 + tilt + horn_low), (hx - 4, hy - 4 + tilt)], "d")
        # Far sharp ear
        b.poly([(hx - 4 - ear_back, hy - 4 + tilt), (hx - 8 - ear_back, hy - 8 + ear_back + tilt), (hx - 1, hy - 5 + tilt)], "m")
        # Angular menacing skull
        b.poly([(hx - 6, hy - 1 + tilt), (hx - 3, hy - 5 + tilt), (hx + 4, hy - 4 + tilt),
                (hx + 4, hy + 3 + tilt), (hx - 4, hy + 4 + tilt)], "l")
        # Dark spiky back-head fur
        b.poly([(hx - 6, hy - 2 + tilt), (hx - 9, hy - 1 + tilt), (hx - 5, hy + 2 + tilt)], "w")
        b.poly([(hx - 5, hy + 1 + tilt), (hx - 8, hy + 4 + tilt), (hx - 3, hy + 4 + tilt)], "m")
        # Near horn nub (sharper & curved back!)
        b.poly([(hx, hy - 4 + tilt), (hx - 5, hy - 9 + tilt + horn_low), (hx - 1, hy - 3 + tilt)], "d")
        b.put(hx - 4, hy - 8 + tilt + horn_low, "W")
        # Near swept pointed ear
        b.poly([(hx - 1 - ear_back, hy - 4 + tilt), (hx - 4 - ear_back * 2, hy - 10 + ear_back + tilt), (hx + 2 - ear_back, hy - 5 + tilt)], "w")
        b.put(hx - 2 - ear_back, hy - 6 + tilt, "r")
        # Sharper angular snout
        b.poly([(hx + 2, hy - 3 + tilt), (hx + 9, hy - 1 + tilt), (hx + 10, hy + 1 + tilt), (hx + 3, hy + 2 + tilt)], "w")
        # Black nose
        b.rect(hx + 9, hy - 1 + tilt, hx + 10, hy + tilt, "n")
        # Glowing crimson forehead rune (matches wolf_evil.png!)
        b.put(hx + 1, hy - 3 + tilt, "R")
        b.put(hx + 2, hy - 2 + tilt, "o")
        # Crimson eye scar stripe
        b.put(hx + 1, hy + 1 + tilt, "r")
        b.put(hx + 2, hy + 1 + tilt, "r")
        # Fierce eyes!
        ex, ey = hx + 2, hy - 1 + tilt
        if eye == "glare":
            b.put(ex, ey - 1, "n")  # angry brow
            b.put(ex + 1, ey, "R")
            b.put(ex + 2, ey, "o")
            b.put(ex, ey, "r")
        elif eye == "blaze":
            b.put(ex, ey, "R")
            b.put(ex + 1, ey, "O")
            b.put(ex + 2, ey, "R")
            b.put(ex + 1, ey - 1, "o")
        elif eye == "shock":
            b.rect(ex, ey - 1, ex + 2, ey + 1, "R")
            b.put(ex + 1, ey, "O")
        elif eye == "squint":
            b.line(ex, ey, ex + 2, ey, "R")
            b.put(ex + 1, ey, "o")
        elif eye == "side":
            b.put(ex, ey, "R")
            b.put(ex + 1, ey, "o")
            b.put(ex + 2, ey, "n")
        # Menacing mouth / fangs!
        if mouth == "snarl":
            b.line(hx + 4, hy + 2 + tilt, hx + 9, hy + 1 + tilt, "n")
            b.put(hx + 6, hy + 2 + tilt, "q")  # sharp white fang!
            b.put(hx + 8, hy + 1 + tilt, "q")
        elif mouth == "open_roar":
            b.poly([(hx + 4, hy + 1 + tilt), (hx + 10, hy - 1 + tilt), (hx + 9, hy + 4 + tilt)], "n")
            b.put(hx + 6, hy + 1 + tilt, "q")
            b.put(hx + 8, hy + 1 + tilt, "q")
            b.put(hx + 7, hy + 3 + tilt, "t")
        elif mouth == "smirk":
            b.line(hx + 5, hy + 2 + tilt, hx + 8, hy + 1 + tilt, "n")
            b.put(hx + 7, hy + 2 + tilt, "q")
        elif mouth == "closed":
            b.line(hx + 5, hy + 2 + tilt, hx + 8, hy + 2 + tilt, "n")

    def draw_evil_jagged_tail(b: Grid, p0: tuple[float, float], p1: tuple[float, float], p2: tuple[float, float]) -> None:
        # Jagged serrated flame-tipped tail (distinct silhouette!)
        b.quad(p0, p1, p2, "m", thick=3)
        mx = int((p0[0] + 2 * p1[0] + p2[0]) / 4)
        my = int((p0[1] + 2 * p1[1] + p2[1]) / 4)
        # Jagged tail spikes
        b.poly([(mx, my - 1), (mx - 3, my - 4), (mx + 2, my - 2)], "l")
        b.poly([(p2[0] + 1, p2[1] + 1), (p2[0] - 2, p2[1] - 3), (p2[0] + 3, p2[1] - 1)], "r")
        b.put(p2[0] - 1, p2[1] - 1, "R")
        b.put(p2[0], p2[1] - 2, "o")

    def draw_evil_mane_spikes(b: Grid, x: int, y: int, flare: int = 0) -> None:
        # Signature jagged spiky ruff sweeping BACK & DOWN (matches wolf_evil.png, never horizontal claw!)
        b.poly([(x, y), (x - 4 - flare, y - 3 - flare), (x + 2, y - 4)], "w")
        b.poly([(x + 1, y + 1), (x - 4 - flare, y + 2), (x + 2, y + 4)], "l")
        b.poly([(x + 3, y + 1), (x + 6, y + 4 + flare), (x + 3, y + 6 + flare), (x + 1, y + 3)], "w")
        b.put(x - 3 - flare, y - 2 - flare, "o")
        b.put(x + 4, y + 5 + flare, "r")

    def draw_evil_sit(breath: int, eye: str, ear_back: int, mouth: str, tail_dy: int, flare: int = 0, horn_low: int = 0) -> tuple[Grid, Grid]:
        b, fx = new_pair()
        draw_evil_jagged_tail(b, (18, 25), (10, 25 + tail_dy), (7, 17 + tail_dy))
        b.ellipse(20, 26, 3.6, 3.5, "s")
        b.line(28, 20, 28, 28, "s", thick=2); draw_evil_paw(b, 27, 29, "s")
        # Leaner sharper torso + crimson flank scar marking!
        b.poly([(15, 25), (18, 16 - breath), (27, 14 - breath), (29, 22), (24, 27)], "l")
        b.ellipse(21, 22, 4.6, 4.2, "m")
        draw_evil_mane_spikes(b, 22, 16 - breath, flare=flare)
        # Signature crimson flank scar
        b.line(18, 22, 21, 25, "r")
        b.line(19, 22, 22, 25, "R")
        # Near hind haunch
        b.ellipse(19, 26, 3.6, 3.5, "l")
        draw_evil_paw(b, 18, 29, "l")
        # Near front leg
        b.line(26, 20 - breath, 26, 28, "l", thick=2)
        draw_evil_paw(b, 25, 29, "w")
        draw_evil_head(b, 26, 12 - breath, eye=eye, ear_back=ear_back, mouth=mouth, horn_low=horn_low)
        return b, fx

    # --- ROW 0: sit (4 frames) ---
    b0, f0 = draw_evil_sit(0, "glare", 0, "snarl", 0)
    finalize_evil("sit_0", b0, f0)
    b1, f1 = draw_evil_sit(1, "blaze", 0, "snarl", -1, flare=1)
    f1.put(38, 11, "o"); f1.put(39, 9, "R")
    finalize_evil("sit_1", b1, f1)
    b2, f2 = draw_evil_sit(1, "glare", 1, "open_roar", -3, flare=1)
    f2.put(6, 12, "R"); f2.put(38, 13, "O"); f2.put(22, 3, "f")
    finalize_evil("sit_2", b2, f2)
    b3, f3 = draw_evil_sit(0, "glare", 0, "snarl", 1)
    f3.put(5, 16, "f"); f3.put(37, 10, "r")
    finalize_evil("sit_3", b3, f3)

    # --- ROW 1: run (4 lower predatory gallop phases w/ ember sparks!) ---
    def draw_evil_run(cx: int, cy: int, tilt: int, head_dy: int, tail_p1: tuple[int, int], tail_p2: tuple[int, int],
                      fl: tuple[int, int, int, int], fr: tuple[int, int, int, int],
                      bl: tuple[int, int, int, int], br: tuple[int, int, int, int]) -> Grid:
        b = Grid()
        draw_evil_jagged_tail(b, (cx - 8, cy - 1 - tilt), tail_p1, tail_p2)
        b.line(bl[0], bl[1], bl[2], bl[3], "s", thick=2); draw_evil_paw(b, bl[2] - 1, bl[3], "s")
        b.line(fl[0], fl[1], fl[2], fl[3], "s", thick=2); draw_evil_paw(b, fl[2] - 1, fl[3], "s")
        # Sleeker predatory silhouette
        b.ellipse(cx, cy, 8.8, 3.4, "l")
        b.poly([(cx - 8, cy - 2 - tilt), (cx + 6, cy - 4 + tilt), (cx + 8, cy + 1), (cx - 6, cy + 2)], "m")
        # Jagged dorsal spikes along spine!
        b.poly([(cx - 4, cy - 3), (cx - 6, cy - 6 - tilt), (cx - 1, cy - 3)], "w")
        b.poly([(cx, cy - 3), (cx - 2, cy - 6), (cx + 3, cy - 3)], "w")
        # Crimson flank flame streak
        b.line(cx - 5, cy, cx + 2, cy + 1, "r")
        b.line(cx - 3, cy, cx + 1, cy, "R")
        draw_evil_mane_spikes(b, cx + 5, cy - 2 + tilt, flare=0)
        b.ellipse(cx - 6, cy + 1 - tilt, 3.1, 2.5, "l")
        b.line(br[0], br[1], br[2], br[3], "l", thick=2); draw_evil_paw(b, br[2] - 1, br[3], "w")
        b.line(fr[0], fr[1], fr[2], fr[3], "l", thick=2); draw_evil_paw(b, fr[2] - 1, fr[3], "w")
        draw_evil_head(b, cx + 10, cy - 4 + tilt + head_dy, ear_back=1, eye="blaze", mouth="open_roar")
        return b

    b = draw_evil_run(22, 20, -1, 1, (10, 19), (5, 15), (26, 22, 21, 29), (28, 22, 24, 28), (17, 22, 22, 28), (16, 21, 20, 29))
    fx = Grid(); fx.put(4, 15, "R"); fx.put(12, 28, "o"); fx.put(8, 25, "f")
    finalize_evil("run_0", b, fx, ground=True)

    b = draw_evil_run(23, 20, 1, -1, (9, 19), (4, 18), (29, 21, 39, 25), (28, 21, 36, 27), (15, 21, 7, 27), (16, 21, 9, 29))
    fx = Grid(); fx.put(3, 18, "O"); fx.put(6, 24, "R"); fx.put(11, 22, "o"); fx.put(2, 21, "f")
    finalize_evil("run_1", b, fx, ground=True)

    b = draw_evil_run(23, 18, 1, -1, (10, 15), (4, 12), (28, 19, 36, 23), (29, 19, 38, 25), (15, 19, 9, 24), (16, 18, 8, 22))
    fx = Grid(); fx.rect(13, 28, 18, 28, "r"); fx.put(4, 11, "o"); fx.put(2, 14, "R"); fx.put(28, 28, "f")
    finalize_evil("run_2", b, fx, ground=False)

    b = draw_evil_run(22, 19, 0, 1, (9, 15), (6, 10), (27, 21, 32, 29), (29, 20, 35, 29), (15, 21, 18, 26), (15, 20, 14, 25))
    fx = Grid(); fx.put(37, 28, "o"); fx.put(38, 27, "R"); fx.put(5, 8, "O"); fx.put(28, 28, "r")
    finalize_evil("run_3", b, fx, ground=True)

    # --- ROW 2: cast (4 frames — dark crimson/ember shadow-fire pillar!) ---
    b, fx = new_pair()
    draw_evil_jagged_tail(b, (15, 24), (8, 22), (6, 17))
    b.line(16, 23, 14, 29, "s", thick=2); draw_evil_paw(b, 13, 29, "s")
    b.line(27, 23, 29, 29, "s", thick=2); draw_evil_paw(b, 28, 29, "s")
    b.ellipse(22, 23, 7.6, 3.6, "l")
    draw_evil_mane_spikes(b, 24, 20, flare=1)
    b.ellipse(17, 23, 3.1, 2.9, "l")
    b.line(16, 24, 15, 29, "l", thick=2); draw_evil_paw(b, 14, 29, "w")
    b.line(26, 24, 28, 29, "l", thick=2); draw_evil_paw(b, 27, 29, "w")
    draw_evil_head(b, 30, 19, tilt=1, eye="blaze", mouth="snarl")
    fx.rect(11, 30, 37, 30, "r")
    fx.put(13, 27, "R"); fx.put(35, 25, "o"); fx.put(22, 28, "O"); fx.put(10, 24, "f")
    finalize_evil("cast_0", b, fx)

    b, fx = new_pair()
    draw_evil_jagged_tail(b, (16, 25), (9, 25), (7, 19))
    b.ellipse(18, 25, 3.4, 3.4, "s")
    b.line(17, 26, 17, 28, "s", thick=2); draw_evil_paw(b, 16, 29, "s")
    b.poly([(16, 24), (19, 14), (27, 13), (27, 22), (22, 27)], "l")
    b.ellipse(23, 14, 4.6, 3.8, "l")
    draw_evil_mane_spikes(b, 22, 14, flare=1)
    b.ellipse(19, 25, 3.4, 3.3, "l")
    b.line(19, 26, 19, 28, "l", thick=2); draw_evil_paw(b, 18, 29, "w")
    b.line(26, 17, 33, 19, "l", thick=2); draw_evil_paw(b, 32, 19, "w")
    draw_evil_head(b, 24, 11, tilt=-1, eye="blaze", ear_back=2, mouth="open_roar", horn_low=1)
    # Organic curved & tapered rising shadow-fire tongues (wide base -> curling 1px tip!)
    fx.quad((5, 29), (2, 24), (4, 19), "r", thick=2)
    fx.quad((4, 21), (6, 17), (3, 14), "r", thick=1)
    fx.quad((5, 29), (4, 25), (5, 21), "o", thick=1)
    fx.put(4, 27, "O"); fx.put(5, 28, "O")
    fx.quad((40, 29), (43, 24), (39, 19), "r", thick=2)
    fx.quad((39, 20), (37, 16), (40, 13), "r", thick=1)
    fx.quad((39, 29), (41, 25), (38, 21), "o", thick=1)
    fx.put(40, 27, "O"); fx.put(39, 28, "O")
    fx.put(9, 13, "R"); fx.put(37, 11, "o"); fx.put(42, 16, "R"); fx.put(22, 3, "f")
    finalize_evil("cast_1", b, fx)

    b, fx = new_pair()
    draw_evil_jagged_tail(b, (16, 25), (8, 23), (5, 16))
    b.ellipse(18, 25, 3.4, 3.4, "s")
    b.line(17, 26, 17, 28, "s", thick=2); draw_evil_paw(b, 16, 29, "s")
    b.poly([(15, 24), (19, 13), (27, 12), (28, 22), (22, 27)], "m")
    # Thick connected neck column joining shoulders seamlessly to skull!
    b.ellipse(23, 12, 5.2, 4.4, "l")
    draw_evil_mane_spikes(b, 21, 14, flare=1)
    b.ellipse(19, 25, 3.4, 3.3, "l")
    b.line(19, 26, 19, 28, "l", thick=2); draw_evil_paw(b, 18, 29, "w")
    b.line(25, 16, 32, 13, "l", thick=2); draw_evil_paw(b, 32, 13, "w")
    draw_evil_head(b, 23, 10, tilt=-1, eye="blaze", ear_back=2, mouth="open_roar", horn_low=2)
    # Skyward snout tip for fierce roaring howl!
    b.put(33, 8, "w"); b.put(34, 8, "n"); b.put(33, 7, "n")
    # Organic curved twin crimson/ember shadow-fire pillars (strictly within rows 3..29)!
    fx.quad((5, 28), (11, 18), (6, 6), "r", thick=3)
    fx.quad((6, 28), (10, 19), (7, 9), "R", thick=2)
    fx.quad((7, 28), (9, 22), (8, 16), "O", thick=1)
    fx.put(8, 4, "R"); fx.put(4, 9, "f"); fx.put(12, 12, "o")
    fx.quad((42, 28), (36, 17), (41, 5), "r", thick=3)
    fx.quad((41, 28), (37, 18), (40, 8), "R", thick=2)
    fx.quad((40, 28), (38, 21), (39, 15), "O", thick=1)
    fx.put(40, 3, "o"); fx.put(44, 10, "f"); fx.put(35, 13, "O")
    fx.quad((6, 29), (24, 30), (42, 29), "R", thick=1)
    fx.quad((10, 29), (24, 30), (38, 29), "o", thick=1)
    draw_star(fx, 24, 2, "R", "O", 1)
    fx.put(15, 5, "f"); fx.put(32, 4, "f"); fx.put(16, 18, "o"); fx.put(34, 19, "O")
    finalize_evil("cast_2", b, fx)

    b, fx = draw_evil_sit(0, "glare", 0, "snarl", -1, flare=1)
    fx.put(36, 12, "R"); fx.put(12, 10, "f"); fx.put(33, 22, "o"); fx.put(8, 14, "r")
    finalize_evil("cast_3", b, fx)

    # --- ROW 3: slapped (4 frames — fierce snarling recoil!) ---
    b, fx = new_pair()
    draw_evil_jagged_tail(b, (15, 25), (8, 27), (5, 23))
    b.ellipse(17, 25, 3.5, 3.4, "s")
    b.line(25, 22, 27, 29, "s", thick=2); draw_evil_paw(b, 26, 29, "s")
    # Rounded organic recoil torso & thick arched neck (NO floating head!)
    b.ellipse(21, 22, 5.6, 4.4, "l")
    b.ellipse(22, 18, 4.2, 3.4, "l")
    b.line(20, 19, 19, 12, "l", thick=5)
    draw_evil_mane_spikes(b, 21, 17, flare=1)
    b.ellipse(17, 25, 3.5, 3.4, "l"); draw_evil_paw(b, 16, 29, "l")
    b.line(24, 22, 24, 29, "l", thick=2); draw_evil_paw(b, 23, 29, "w")
    draw_evil_head(b, 19, 12, tilt=-1, eye="shock", ear_back=2, mouth="open_roar")
    # Fierce crimson slash/impact starburst!
    draw_slap_burst(fx, 33, 12, "r", "R", "y")
    fx.line(30, 8, 38, 16, "R")
    fx.put(39, 10, "o"); fx.put(31, 17, "O")
    finalize_evil("slapped_0", b, fx)

    b, fx = new_pair()
    draw_evil_jagged_tail(b, (16, 25), (9, 27), (6, 24))
    b.ellipse(19, 26, 3.4, 3.3, "s")
    b.line(27, 22, 28, 29, "s", thick=2); draw_evil_paw(b, 27, 29, "s")
    b.ellipse(21, 22, 5.5, 4.4, "l")
    b.ellipse(25, 19, 4.1, 3.4, "l")
    draw_evil_mane_spikes(b, 22, 17, flare=1)
    b.ellipse(18, 26, 3.5, 3.3, "l"); draw_evil_paw(b, 17, 29, "l")
    b.line(25, 22, 24, 29, "l", thick=2); draw_evil_paw(b, 23, 29, "w")
    draw_evil_head(b, 24, 15, tilt=1, eye="blaze", ear_back=2, mouth="snarl", horn_low=1)
    # Angry pulsing cross-vein + ember stars!
    fx.stamp_rows(30, 5, ["R.R", ".o.", "R.R"])
    draw_star(fx, 18, 6, "R", "O", 1)
    fx.put(23, 3, "o")
    finalize_evil("slapped_1", b, fx)

    b, fx = new_pair()
    draw_evil_jagged_tail(b, (16, 25), (9, 23), (5, 19))
    b.ellipse(19, 25, 3.4, 3.3, "s")
    b.line(27, 22, 28, 29, "s", thick=2); draw_evil_paw(b, 27, 29, "s")
    b.ellipse(22, 22, 5.5, 4.4, "l")
    b.ellipse(26, 18, 4.2, 3.4, "l")
    draw_evil_mane_spikes(b, 22, 16, flare=2)
    b.ellipse(18, 25, 3.5, 3.4, "l"); draw_evil_paw(b, 17, 29, "l")
    b.line(25, 21, 25, 29, "l", thick=2); draw_evil_paw(b, 24, 29, "w")
    draw_evil_head(b, 27, 14, tilt=1, eye="squint", ear_back=2, mouth="open_roar")
    fx.quad((13, 9), (11, 13), (14, 17), "R", thick=1)
    fx.quad((38, 9), (41, 13), (38, 17), "o", thick=1)
    fx.put(14, 6, "O"); fx.put(37, 7, "R")
    finalize_evil("slapped_2", b, fx)

    b, fx = draw_evil_sit(0, "side", 2, "snarl", 1, flare=1, horn_low=1)
    fx.stamp_rows(37, 10, [".f.", "ff.", ".o."])
    finalize_evil("slapped_3", b, fx)

    # --- ROW 4: petted (4 frames — reluctant grumpy ear-flatten + tiny ember smirk!) ---
    b, fx = draw_evil_sit(0, "side", 2, "closed", 0, horn_low=2)
    fx.put(34, 6, "f"); fx.put(36, 5, "r")
    finalize_evil("petted_0", b, fx)

    b, fx = draw_evil_sit(0, "squint", 2, "closed", -1, horn_low=2)
    # Tiny reluctant blush-ember cheek glint
    fx.put(29, 13, "R")
    fx.put(20, 4, "o")
    finalize_evil("petted_1", b, fx)

    b, fx = draw_evil_sit(1, "squint", 2, "smirk", -2, horn_low=1)
    # Tiny cheeky dark-crimson heart + ember spark!
    draw_heart(fx, 33, 2, "R", "o", small=True)
    fx.put(17, 7, "O"); fx.put(39, 5, "o")
    finalize_evil("petted_2", b, fx)

    b, fx = draw_evil_sit(0, "side", 2, "smirk", 0, horn_low=2)
    fx.put(35, 3, "r"); fx.put(11, 15, "f")
    finalize_evil("petted_3", b, fx)

    return body_frames, fx_frames


def write_spec(name: str, palette: dict, outline: dict, layer_name: str, frames: list[dict]) -> Path:
    rows_names = ["sit", "run", "cast", "slapped", "petted"]
    clips = {}
    for rn in rows_names:
        clips[rn] = {
            "frames": [f"{rn}_{i}" for i in range(4)],
            "duration_ms": [160, 140, 160, 150] if rn != "run" else [110, 100, 110, 100],
            "loop": rn in ("sit", "run", "petted"),
        }
    spec = {
        "schema": "codeart2d.pixelspec.v1",
        "name": name,
        "canvas": [W, H],
        "anchor_px": [24, 30],
        "palette": palette,
        "outline": outline,
        "layers": [{"name": layer_name, "z": 0, "origin": [0, 0], "rows": ["." * W] * H}],
        "frames": frames,
        "clips": clips,
    }
    p = OUT_SRC / f"{name}.pixelspec.json"
    p.write_text(json.dumps(spec, indent=2) + "\n", encoding="utf-8")
    return p


def main() -> None:
    OUT_SRC.mkdir(parents=True, exist_ok=True)
    gb, gf = build_good_wolf_frames()
    eb, ef = build_evil_wolf_frames()

    paths = [
        write_spec("wolf_good_body", GOOD_PALETTE, {"mode": "solid", "color": "k"}, "body", gb),
        write_spec("wolf_good_fx", GOOD_PALETTE, {"mode": "none"}, "fx", gf),
        write_spec("wolf_evil_body", EVIL_PALETTE, {"mode": "solid", "color": "k"}, "body", eb),
        write_spec("wolf_evil_fx", EVIL_PALETTE, {"mode": "none"}, "fx", ef),
    ]
    for p in paths:
        print(f"Wrote {p} ({p.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
