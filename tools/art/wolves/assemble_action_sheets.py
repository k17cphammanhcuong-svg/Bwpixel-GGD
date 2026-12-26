#!/usr/bin/env python3
"""Assemble rendered codeart2d PixelSpec frames (48x32) into 4x5 WebP sheets (768x640 @ 4x scale).

Composites <wolf>_body (solid 1px outline) + <wolf>_fx (un-outlined glowing FX),
upscales exact 4x nearest-neighbor (192x128 per cell), saves lossless WebP to
/tmp/bw-art-pack/wolves/, and writes zoomed review PNGs to /tmp/bw-audit-qa/m2_review/.

Provenance: code-drawn via agent-sprite-forge codeart2d (no image model).
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

RENDERED = Path("/tmp/bw-art-pack/source/wolves/rendered")
OUT_DIR = Path("/tmp/bw-art-pack/wolves")
REVIEW_DIR = Path("/tmp/bw-audit-qa/m2_review")

ROWS = ["sit", "run", "cast", "slapped", "petted"]
COLS = 4
SCALE = 4
LOG_W, LOG_H = 48, 32
CELL_W, CELL_H = LOG_W * SCALE, LOG_H * SCALE  # 192 x 128


def load_frame(folder: Path, name: str) -> Image.Image:
    p = folder / "base" / "frames" / f"{name}.png"
    if p.exists():
        return Image.open(p).convert("RGBA")
    # Empty frame (e.g., sit_0 fx)
    return Image.new("RGBA", (LOG_W, LOG_H), (0, 0, 0, 0))


def build_sheet(wolf: str) -> None:
    body_dir = RENDERED / f"{wolf}_body"
    fx_dir = RENDERED / f"{wolf}_fx"
    sheet_log = Image.new("RGBA", (LOG_W * COLS, LOG_H * len(ROWS)), (0, 0, 0, 0))
    logical_frames_dir = RENDERED / f"{wolf}_composited_1x"
    cells_4x_dir = RENDERED / f"{wolf}_cells_4x"
    logical_frames_dir.mkdir(parents=True, exist_ok=True)
    cells_4x_dir.mkdir(parents=True, exist_ok=True)

    foot_ys = []
    for r, row_name in enumerate(ROWS):
        for c in range(COLS):
            fname = f"{row_name}_{c}"
            body = load_frame(body_dir, fname)
            fx = load_frame(fx_dir, fname)
            # Composite FX over body (glowing sparks/hearts/stars/rings crisp & un-outlined!)
            comp = body.copy()
            comp.alpha_composite(fx)
            # Enforce strict binary alpha
            arr = np.array(comp)
            arr[..., 3] = np.where(arr[..., 3] >= 128, 255, 0).astype(np.uint8)
            arr[arr[..., 3] == 0] = 0
            comp = Image.fromarray(arr, "RGBA")
            comp.save(logical_frames_dir / f"{r}_{c}_{fname}.png")

            # Track body foot_y in 4x coordinates
            barr = np.array(body)
            ys = np.where(barr[..., 3] > 0)[0]
            if len(ys):
                foot_ys.append((fname, int(ys.max()), int(ys.max() * SCALE + (SCALE - 1))))

            sheet_log.paste(comp, (c * LOG_W, r * LOG_H))
            up = comp.resize((CELL_W, CELL_H), Image.NEAREST)
            up.save(cells_4x_dir / f"{r}_{c}_{fname}.png")

    sheet_4x = sheet_log.resize((CELL_W * COLS, CELL_H * len(ROWS)), Image.NEAREST)
    out_path = OUT_DIR / f"{wolf}_actions.webp"
    sheet_4x.save(out_path, "WEBP", lossless=True, method=6)

    # Save exact PNG too inside rendered/ for sheet_qc if helpful
    sheet_4x.save(RENDERED / f"{wolf}_actions.png")

    # Verify round-trip lossless WebP
    rt = np.array(Image.open(out_path).convert("RGBA"))
    semi = int(((rt[..., 3] > 0) & (rt[..., 3] < 255)).sum())
    r_c, g_c, b_c = rt[..., 0].astype(int), rt[..., 1].astype(int), rt[..., 2].astype(int)
    vis = rt[..., 3] > 0
    strict_mag = int((vis & (r_c >= 220) & (b_c >= 200) & (g_c <= 60)).sum())
    print(f"Saved {out_path} {sheet_4x.size[0]}x{sheet_4x.size[1]} ({out_path.stat().st_size:,} B) | semi={semi} strict_mag={strict_mag}")
    grounded = [(n, ly, py) for n, ly, py in foot_ys if n != "run_2"]
    print(f"  Body foot_y (excluding airborne run_2): logical={[x[1] for x in grounded]}, 4x_bottom={[x[2] for x in grounded]}")
    airborne = [x for x in foot_ys if x[0] == "run_2"]
    print(f"  Airborne run_2 foot_y: {airborne}")

    # Build zoomed review sheets (checker, dark, light) with cell grid + row labels + foot baseline guide!
    make_review(sheet_4x, wolf)


def make_review(sheet_4x: Image.Image, wolf: str) -> None:
    REVIEW_DIR.mkdir(parents=True, exist_ok=True)
    # 2x display of the 4x sheet = 1536x1280 (huge & crystal clear for visual inspection!)
    disp = sheet_4x.resize((sheet_4x.width, sheet_4x.height), Image.NEAREST)
    w, h = disp.size

    for mode in ("checker", "dark", "light"):
        if mode == "checker":
            arr = np.empty((h, w, 3), dtype=np.uint8)
            yy, xx = np.indices((h, w))
            chk = (((yy // 16) + (xx // 16)) % 2 == 0)
            arr[chk] = (224, 230, 238)
            arr[~chk] = (192, 200, 212)
            bg = Image.fromarray(arr, "RGB").convert("RGBA")
        elif mode == "dark":
            bg = Image.new("RGBA", (w, h), (22, 26, 38, 255))
        else:
            bg = Image.new("RGBA", (w, h), (242, 245, 248, 255))
        bg.alpha_composite(disp)
        dr = ImageDraw.Draw(bg)
        # Draw subtle cell grid + row labels + foot baseline at y=121
        for r, rname in enumerate(ROWS):
            y0 = r * CELL_H
            dr.line([(0, y0), (w, y0)], fill=(120, 140, 180, 140), width=1)
            dr.line([(0, y0 + 121), (w, y0 + 121)], fill=(255, 80, 80, 90), width=1)
            dr.text((6, y0 + 4), rname.upper(), fill=(255, 230, 80) if mode == "dark" else (30, 40, 70))
        for c in range(COLS):
            x0 = c * CELL_W
            dr.line([(x0, 0), (x0, h)], fill=(120, 140, 180, 140), width=1)
        bg.convert("RGB").save(REVIEW_DIR / f"{wolf}_actions_{mode}.png")


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for wolf in ("wolf_good", "wolf_evil"):
        build_sheet(wolf)


if __name__ == "__main__":
    main()
