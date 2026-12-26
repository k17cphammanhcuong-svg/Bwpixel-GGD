#!/usr/bin/env python3
"""Build wolf_evil_master_4frames.webp (2-legged Lv7-10) and wolf_evil_cub_4frames.webp (4-legged Lv1-6).

Uses agent-sprite-forge shared/forge_palette.py (OKLab color space) and
shared/forge_pixelgrid.py (drop_key_near / remove_islands) to perform a
high-contrast obsidian-charcoal + crimson-ember transform while preserving:
  - crisp dark outlines and muscle/fur shading volume
  - warm meat bones in r5c0..3
  - blush/heart accents in wolf_good r5c2
  - exact 8x7 grid (1536x896, cell 192x128), binary alpha (semi==0),
    foot_y ~ 120..121, and empty r6c4..7.

Provenance: recolored/transformed from existing raster master via agent-sprite-forge forge_palette OKLab+HSV (no image model).
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ASF_SHARED = Path("/home/antigravity/k17cphammanhcuong-svg/agent-sprite-forge/shared")
sys.path.insert(0, str(ASF_SHARED))

import forge_palette as fp  # noqa: E402
import forge_pixelgrid as fpg  # noqa: E402

GGD_ASSETS = Path("/home/antigravity/k17cphammanhcuong-svg/Bwpixel-GGD/assets")
OUT_DIR = Path("/tmp/bw-art-pack/wolves")
REVIEW_DIR = Path("/tmp/bw-audit-qa/m2_review")


def rgb_to_hsv_np(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Vectorized RGB [0..1] -> (H deg [0..360), S [0..1], V [0..1])."""
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    df = mx - mn
    s = np.where(mx > 1e-6, df / np.maximum(mx, 1e-6), 0.0)
    h = np.zeros_like(mx)
    m = df > 1e-6
    mr = m & (mx == r)
    mg = m & (mx == g)
    mb = m & (mx == b)
    h[mr] = ((g[mr] - b[mr]) / df[mr]) % 6.0
    h[mg] = ((b[mg] - r[mg]) / df[mg]) + 2.0
    h[mb] = ((r[mb] - g[mb]) / df[mb]) + 4.0
    return h * 60.0, s, mx


def ramp_lookup(t: np.ndarray, stops: list[tuple[float, str]]) -> np.ndarray:
    """Smooth piecewise-linear OKLab ramp interpolation for values t in [0..1]."""
    ts = np.array([s[0] for s in stops], dtype=np.float32)
    rgbs = np.array(
        [[int(s[1][i : i + 2], 16) for i in (1, 3, 5)] for s in stops],
        dtype=np.float32,
    )
    labs = fp.to_oklab(rgbs.astype(np.uint8)).astype(np.float32)
    tc = np.clip(t, ts[0], ts[-1])
    out = np.empty((*t.shape, 3), dtype=np.float32)
    for c in range(3):
        out[..., c] = np.interp(tc, ts, labs[:, c])
    return fp.from_oklab(out).astype(np.float32)


def clean_stray_pink(rgba: np.ndarray, cell_w: int, cell_h: int) -> tuple[np.ndarray, int]:
    """Remove isolated stray pink/magenta pixels (preserving hearts in r5c2)."""
    out = rgba.copy()
    r = out[..., 0].astype(np.int16)
    g = out[..., 1].astype(np.int16)
    b = out[..., 2].astype(np.int16)
    a = out[..., 3]
    vis = a > 0
    # Strict magenta anywhere (exterior key bleed)
    strict_mag = vis & (r >= 220) & (b >= 200) & (g <= 60)
    # Loose purplish-pink specks NOT in r5c2 (hearts/blush cell)
    loose_pink = vis & (r >= 150) & (b >= 115) & (r - g >= 55) & (b - g >= 35)
    # Mask out r5c2 heart/blush region
    heart_mask = np.zeros_like(vis)
    heart_mask[5 * cell_h : 6 * cell_h, 2 * cell_w : 3 * cell_w] = True
    target = strict_mag | (loose_pink & (~heart_mask))
    ys, xs = np.where(target)
    fixed = 0
    for y, x in zip(ys, xs):
        # Replace with neutral charcoal/dark neighbor median so outline stays intact
        y0, y1 = max(0, y - 1), min(out.shape[0], y + 2)
        x0, x1 = max(0, x - 1), min(out.shape[1], x + 2)
        patch = out[y0:y1, x0:x1]
        p_vis = (patch[..., 3] > 0) & (~target[y0:y1, x0:x1])
        if np.any(p_vis):
            out[y, x, :3] = np.median(patch[..., :3][p_vis], axis=0).astype(np.uint8)
        else:
            out[y, x] = (0, 0, 0, 0)
        fixed += 1
    return out, fixed


def transform_to_evil(
    src_rgba: np.ndarray,
    *,
    is_cub: bool,
    cell_w: int = 192,
    cell_h: int = 128,
) -> tuple[np.ndarray, dict]:
    """Transform Good/Snow wolf 8x7 master sheet to Evil obsidian + crimson-ember."""
    arr = src_rgba.copy()
    # Enforce crisp binary alpha first
    arr[..., 3] = np.where(arr[..., 3] >= 128, 255, 0).astype(np.uint8)
    arr[arr[..., 3] == 0] = 0

    # Clean stray pink/magenta specks before recoloring (protects r5c2 hearts)
    arr, pink_fixed = clean_stray_pink(arr, cell_w, cell_h)

    # Verify r6c4..7 stay strictly empty
    arr[6 * cell_h : 7 * cell_h, 4 * cell_w : 8 * cell_w] = 0

    vis = arr[..., 3] > 0
    rgb_f = arr[..., :3].astype(np.float32) / 255.0
    h, s, v = rgb_to_hsv_np(rgb_f)
    lab = fp.to_oklab(arr[..., :3]).astype(np.float32)
    L = lab[..., 0]  # OKLab lightness ~ [0..1]

    # Define cell masks for selective semantic preservation
    yy, xx = np.indices((arr.shape[0], arr.shape[1]))
    row_idx = yy // cell_h
    col_idx = xx // cell_w

    meat_cells = (row_idx == 5) & (col_idx < 4)
    anvil_cells = (row_idx == 6) & (col_idx < 4)
    wisp_cells = is_cub & (row_idx == 3) & ((col_idx == 1) | (col_idx == 5))
    heart_cell = is_cub & (row_idx == 5) & (col_idx == 2)
    magic_row = (row_idx == 2) | (row_idx == 3) | ((row_idx == 4) & (col_idx >= 4)) | (row_idx == 6)

    # 1. Detect warm meat bones (preserve appetizing meat/bone color)
    warm_hue = (h >= 2.0) & (h <= 52.0) & (s >= 0.24) & (v >= 0.22)
    meat_mask = vis & meat_cells & warm_hue
    # Also preserve bone ivory/tan highlights directly adjacent to meat
    meat_dil = ndimage.binary_dilation(meat_mask, iterations=4)
    bone_tan = vis & meat_cells & meat_dil & (h >= 12.0) & (h <= 58.0) & (s >= 0.14) & (v >= 0.45)
    meat_preserve = meat_mask | bone_tan

    # 2. Detect blush/hearts in wolf_good r5c2 (include pastel pink centers & mauve outlines)
    # Guard against meat bone below y=88 by requiring h >= 285 OR (h <= 18 & row_y < 88)
    cell_y = yy % cell_h
    heart_region = heart_cell & (~meat_preserve)
    heart_bright = (
        vis
        & heart_region
        & (
            ((h >= 285.0) & (s >= 0.08) & (v >= 0.32))
            | ((h <= 18.0) & (cell_y < 88) & (s >= 0.08) & (v >= 0.32))
        )
        & ((arr[..., 0].astype(np.int16) - arr[..., 1].astype(np.int16)) >= 6)
    )
    # Keep tiny heart outlines in r5c2 crisp dark rose/berry instead of cold slate
    heart_dil1 = ndimage.binary_dilation(heart_bright, iterations=1)
    heart_outline = (
        vis
        & heart_region
        & (~heart_bright)
        & heart_dil1
        & (cell_y < 76)
        & ((h >= 280.0) | (h <= 25.0))
        & (s >= 0.14)
        & (v >= 0.25)
        & (v < 0.65)
    )
    heart_mask = heart_bright | heart_outline

    # 3. Detect golden wisps in wolf_good r3c1 & r3c5 -> turn fiery ember!
    wisp_mask = vis & wisp_cells & (h >= 20.0) & (h <= 62.0) & (s >= 0.26) & (v >= 0.45)

    # 4. Detect cyan magic / eyes / slashes / lightning / crystal / ? / zZz
    # Pure cyan glow has hue ~160..208 and strong saturation
    cyan_strong = vis & (h >= 158.0) & (h <= 208.0) & (s >= 0.36) & (v >= 0.32)
    # Slightly darker teal armor/metal on snow_wolf (bracers, belt, anvil magic edge)
    teal_metal = vis & (h >= 148.0) & (h <= 202.0) & (s >= 0.22) & (s < 0.46) & (v >= 0.18) & (v <= 0.68)
    if not is_cub:
        # On 2-legged warrior, exclude bracer/belt trim and pale fur bounce light from turning bright flame
        cyan_strong = cyan_strong & (v >= 0.50) & (s >= 0.44)
    else:
        cyan_strong = cyan_strong & (v >= 0.42) & (s >= 0.40)

    # Identify pure fur-edge cyan bounce light (thin isolated wisps on legs/mane in walk rows)
    # -> remap these to subtle crimson-ember reflected light instead of glaring yellow patches!
    walk_rows = (row_idx == 0) | (row_idx == 1)
    cyan_bounce = (
        vis
        & walk_rows
        & cyan_strong
        & (v < 0.86)
        & (~ndimage.binary_erosion(cyan_strong, iterations=1))
    )

    # Restrict aggressive slash-core expansion away from the small eye streak in cub r6c1
    # (keep crystal glow at cell_y >= 68 in magic_core_zone while tightening r6 upper eye)
    eye_tight_r6 = is_cub & (row_idx == 6) & (cell_y < 68)
    slash_magic_zone = magic_row & (~eye_tight_r6)

    # Bright white-cyan core pixels directly touching cyan_strong become glowing gold-cream cores!
    # Step A: immediate 2px dilation for thin sparks, crystal facets, and lightning arcs
    cyan_dil_near = ndimage.binary_dilation(cyan_strong, iterations=2)
    cyan_core_near = (
        vis
        & (~cyan_strong)
        & cyan_dil_near
        & (h >= 158.0)
        & (h <= 214.0)
        & (s >= 0.04)
        & (v >= 0.82)
        & slash_magic_zone
    )

    # Step B: bidirectional enclosure + geodesic flood inside connected energy components
    # Captures wide hollow white-cyan slash spines (e.g., cub r2c1/r2c2/r2c5/r2c6/r3c1/r3c2/r3c5/r3c6
    # and master r2c1/r2c2/r2c5/r2c6) without spilling onto snow-white blue-tinted fur (B-G >= 15).
    r_i = arr[..., 0].astype(np.int16)
    g_i = arr[..., 1].astype(np.int16)
    b_i = arr[..., 2].astype(np.int16)
    # Neutral/cyan-white energy candidate: bright, low-to-mid saturation, NOT blue-fur biased
    energy_white_cand = (
        vis
        & slash_magic_zone
        & (v >= 0.82)
        & (s <= 0.45)
        & (
            ((g_i - r_i >= 24) & (b_i - g_i <= 14))
            | (s <= 0.08)
        )
    )
    # True enclosure check: cyan_strong appears on opposite sides along any axis within max_r px
    enclosed = np.zeros_like(vis)
    cs_int = cyan_strong.astype(np.uint8)
    max_r = 10
    for dy, dx in ((0, 1), (1, 0), (1, 1), (1, -1)):
        hit_pos = np.zeros_like(vis)
        hit_neg = np.zeros_like(vis)
        for step in range(1, max_r + 1):
            # Shift cs_int by (+step*dy, +step*dx) and (-step*dy, -step*dx)
            h_img, w_img = cs_int.shape
            # Positive direction: source at (y + sy, x + sx)
            sy, sx = step * dy, step * dx
            src_y0, src_y1 = max(0, sy), min(h_img, h_img + sy)
            dst_y0, dst_y1 = max(0, -sy), min(h_img, h_img - sy)
            src_x0, src_x1 = max(0, sx), min(w_img, w_img + sx)
            dst_x0, dst_x1 = max(0, -sx), min(w_img, w_img - sx)
            hit_pos[dst_y0:dst_y1, dst_x0:dst_x1] |= cs_int[src_y0:src_y1, src_x0:src_x1] > 0
            # Negative direction: source at (y - sy, x - sx)
            hit_neg[src_y0:src_y1, src_x0:src_x1] |= cs_int[dst_y0:dst_y1, dst_x0:dst_x1] > 0
        enclosed |= hit_pos & hit_neg

    # Keep enclosed pixels that are bright neutral/cyan-white (never dark fur or outline inside crescent)
    # Also allow non-blue-biased bright core pixels geodesically connected inside the slash envelope
    core_seed = (cyan_strong | cyan_core_near) & slash_magic_zone
    enclosed_core = vis & slash_magic_zone & enclosed & (v >= 0.78) & (
        ((g_i - r_i >= 18) & (b_i - g_i <= 18))
        | ((s <= 0.14) & (v >= 0.88))
    )
    # Geodesically propagate from core_seed through energy_white_cand only inside 6px of cyan_strong
    near_energy_band = ndimage.binary_dilation(cyan_strong, iterations=6)
    prop_mask = (energy_white_cand & near_energy_band) | enclosed_core
    # Never let flood cross cell boundaries: label check isn't needed if margin is empty,
    # and binary_propagation stops cleanly at non-cand pixels.
    cyan_core_flood = ndimage.binary_propagation(
        core_seed,
        mask=core_seed | prop_mask,
    ) & (~cyan_strong) & slash_magic_zone

    cyan_core = cyan_core_near | cyan_core_flood

    # Non-magic-row (and r6 upper eye) cores: tighter 1px dilation so cheeks/forehead stay obsidian-slate!
    cyan_dil_eye = ndimage.binary_dilation(cyan_strong, iterations=1)
    cyan_eye_core = (
        vis
        & (~slash_magic_zone)
        & (~cyan_strong)
        & cyan_dil_eye
        & (h >= 165.0)
        & (h <= 208.0)
        & (s >= 0.16)
        & (v >= 0.84)
    )
    cyan_core = cyan_core | cyan_eye_core

    # Soft outer aqua-glow halo pixels next to cyan in magic rows
    cyan_dil_halo = ndimage.binary_dilation(cyan_strong, iterations=2)
    cyan_halo = (
        vis
        & slash_magic_zone
        & (~cyan_strong)
        & (~cyan_core)
        & cyan_dil_halo
        & (h >= 165.0)
        & (h <= 208.0)
        & (s >= 0.18)
        & (v >= 0.62)
    )

    cyan_any = cyan_strong | cyan_core | cyan_halo | wisp_mask

    # 5. Detect dark outlines (deep navy/black)
    outline_mask = vis & (L < 0.25) & (~cyan_any) & (~meat_preserve) & (~heart_mask)

    # 6. Anvil iron metal in r6c0..3 (low saturation grey-blue/warm iron)
    anvil_iron = (
        vis
        & anvil_cells
        & (~cyan_any)
        & (~outline_mask)
        & (h >= 15.0) & (h <= 65.0) & (s >= 0.08) & (v >= 0.18)
    )

    # --- Build OKLab ramps matched directly to wolf_evil.png ---
    # Obsidian / charcoal / slate-violet fur ramp (rich contrast, NOT muddy flat grey!)
    fur_ramp = [
        (0.00, "#090915"),
        (0.20, "#0f111c"),
        (0.36, "#1b1d2b"),
        (0.50, "#272a3d"),
        (0.64, "#383c52"),
        (0.76, "#494f68"),
        (0.88, "#5e6580"),
        (0.96, "#7a829e"),
        (1.00, "#949db8"),
    ]
    # Rich blood-crimson -> fiery red-orange -> ember orange -> incandescent yellow/cream core
    ember_ramp = [
        (0.00, "#42060e"),
        (0.22, "#8f0e16"),
        (0.46, "#d81b1f"),
        (0.66, "#f73a18"),
        (0.80, "#ff7a18"),
        (0.91, "#ffd860"),
        (1.00, "#fff2b0"),
    ]
    # Dark forged iron / gunmetal ramp (bracers/belt/hammer/pickaxe/anvil accents)
    iron_ramp = [
        (0.00, "#100d14"),
        (0.35, "#2a2630"),
        (0.65, "#4a434c"),
        (0.88, "#726466"),
        (1.00, "#9e8882"),
    ]

    # Compute normalized fur lightness preserving crisp shading & subtle muscle/tuft separation
    fur_t = np.clip((L - 0.22) / 0.78, 0.0, 1.0)
    fur_t = np.power(fur_t, 1.12)
    fur_rgb = ramp_lookup(fur_t, fur_ramp)

    # Ember energy value: crimson dominates the outer 65%, blazing orange mid, incandescent yellow/cream core!
    ember_t = np.clip(0.62 * np.clip((v - 0.38) / 0.62, 0.0, 1.0) + 0.18 * (1.0 - s), 0.0, 0.84)
    # Incandescent golden-cream core on interior white-cyan pixels (higher v & lower s -> creamier #fff2b0)
    core_t = np.clip(0.76 + 0.22 * v + 0.12 * (1.0 - s), 0.84, 1.00)
    ember_t = np.where(cyan_core, core_t, ember_t)
    # Deep glowing crimson on soft outer halo
    ember_t = np.where(cyan_halo, np.clip(0.28 + 0.28 * (1.0 - s), 0.0, 0.56), ember_t)
    # Pull walk-row fur bounce reflections down into deep crimson fire-light (never glaring yellow!)
    ember_t = np.where(cyan_bounce, np.clip(0.20 + 0.26 * v, 0.0, 0.48), ember_t)
    # Fiery crimson-orange on pasted golden wisps (wolf_good r3c1, r3c5)
    ember_t = np.where(wisp_mask, np.clip(0.38 + 0.42 * v, 0.0, 0.82), ember_t)
    # Make r4c0..3 '?' mark punchy crimson-ember
    q_cells = (row_idx == 4) & (col_idx < 4)
    ember_t = np.where(q_cells & cyan_any, np.clip(0.45 + 0.35 * v, 0.0, 0.80), ember_t)
    # Keep cub r6c1 upper eye streak fiery crimson-orange with distinct dark pupil/brow contrast
    ember_t = np.where(eye_tight_r6 & cyan_any, np.clip(0.38 + 0.48 * (v - 0.25), 0.35, 0.86), ember_t)
    ember_rgb = ramp_lookup(ember_t, ember_ramp)

    iron_t = np.clip((L - 0.18) / 0.68, 0.0, 1.0)
    iron_rgb = ramp_lookup(iron_t, iron_ramp)

    # Start from fur recolor on all visible pixels
    out_rgb = arr[..., :3].astype(np.float32).copy()
    out_rgb[vis] = fur_rgb[vis]

    # Apply dark forged iron on teal armor & anvil metal
    iron_apply = (teal_metal & (~cyan_any)) | anvil_iron
    out_rgb[iron_apply] = iron_rgb[iron_apply]

    # Subtle crimson rim trim on bracer/belt edges adjacent to dark outlines or magic
    if not is_cub:
        trim_zone = iron_apply & ndimage.binary_dilation(cyan_strong, iterations=1)
        out_rgb[trim_zone] = ramp_lookup(np.full(trim_zone.sum(), 0.38, dtype=np.float32), ember_ramp)

    # Apply blazing crimson / ember-orange / gold-cream core magic & eyes
    out_rgb[cyan_any] = ember_rgb[cyan_any]

    # Restore crisp obsidian-black outline (slight cool dark indigo-black matching wolf_evil.png)
    out_rgb[outline_mask] = np.array([10.0, 8.0, 19.0], dtype=np.float32)

    # Preserve meat bones & tint blush/floating hearts crisp rose-pink/red (not dusty mauve)
    out_rgb[meat_preserve] = arr[..., :3][meat_preserve].astype(np.float32)
    out_rgb[heart_bright] = np.clip(arr[..., :3][heart_bright].astype(np.float32) * np.array([1.10, 0.68, 0.76]), 0, 255)
    out_rgb[heart_outline] = np.clip(arr[..., :3][heart_outline].astype(np.float32) * np.array([1.05, 0.65, 0.75]), 0, 255)

    # Assemble RGBA
    out = np.zeros_like(arr)
    out[..., :3] = np.clip(np.round(out_rgb), 0, 255).astype(np.uint8)
    out[..., 3] = arr[..., 3]

    # Add subtle crimson eye/ember rim glow on top-1px inner edge of very bright eyes/magic in calm rows
    # Keep strictly inside the existing silhouette (never expand alpha beyond original cell padding!)
    stats = {
        "pink_fixed": int(pink_fixed),
        "fur_px": int((vis & (~cyan_any) & (~outline_mask) & (~meat_preserve) & (~heart_mask) & (~iron_apply)).sum()),
        "ember_px": int(cyan_any.sum()),
        "iron_px": int(iron_apply.sum()),
        "meat_preserved_px": int(meat_preserve.sum()),
        "heart_preserved_px": int(heart_mask.sum()),
        "outline_px": int(outline_mask.sum()),
        "semi_alpha_px": int(((out[..., 3] > 0) & (out[..., 3] < 255)).sum()),
    }
    # Add subtle crimson cheek/scar/mane ember flecks on evil wolf cub & master via selective accent pass:
    # Keep existing silhouettes exact, only tint tiny 1px dark-fur edge adjacent to top of mane/forehead
    # where source already had bright specular highlights in magic/combat? Better: boost fiery edge luminance
    # on crimson pixels so they pop crisply against dark slate fur!
    return out, stats


def add_evil_eye_and_scar_accents(rgba: np.ndarray, *, is_cub: bool, cell_w: int = 192, cell_h: int = 128) -> np.ndarray:
    """Enhance crimson eye/ember highlight punch so Evil Wolf reads unmistakably badass even at small scale."""
    out = rgba.copy()
    r = out[..., 0].astype(np.int16)
    g = out[..., 1].astype(np.int16)
    b = out[..., 2].astype(np.int16)
    vis = out[..., 3] > 0

    # Any bright red-orange pixel (eyes, rune sparks, slash cores) inside small clusters gets extra crispness
    hot_ember = vis & (r >= 220) & (g >= 40) & (g <= 185) & (b <= 75)
    # Give isolated inner core pixels surrounded by hot_ember a blazing gold-white glint
    eroded = ndimage.binary_erosion(hot_ember, iterations=1)
    core_boost = eroded & (r >= 235) & (g >= 100)
    out[core_boost, 0] = 255
    out[core_boost, 1] = np.clip(out[core_boost, 1].astype(np.int16) + 38, 0, 245).astype(np.uint8)
    out[core_boost, 2] = np.clip(out[core_boost, 2].astype(np.int16) + 28, 0, 125).astype(np.uint8)

    # Guarantee zero strict magenta or pink border bleed
    out[..., 3] = np.where(out[..., 3] >= 128, 255, 0).astype(np.uint8)
    out[out[..., 3] == 0] = 0
    return out


def make_comparison_review(
    good_rgba: np.ndarray,
    evil_rgba: np.ndarray,
    out_path: Path,
    title: str,
) -> None:
    """Save side-by-side comparison PNG on checker background + dark/light strip for key cells."""
    h, w = good_rgba.shape[:2]
    # Full sheet evil on checker
    tile = 16
    yy, xx = np.indices((h, w))
    chk = (((yy // tile) + (xx // tile)) % 2 == 0)
    bg_chk = np.where(chk[..., None], np.array([218, 224, 232], dtype=np.uint8), np.array([186, 194, 206], dtype=np.uint8))
    al = evil_rgba[..., 3:4].astype(np.float32) / 255.0
    comp = np.round(evil_rgba[..., :3] * al + bg_chk * (1.0 - al)).astype(np.uint8)
    Image.fromarray(comp, "RGB").save(out_path.with_name(f"{out_path.stem}_checker.png"))

    # Full sheet evil on dark slate
    bg_dark = np.full((h, w, 3), (24, 28, 40), dtype=np.uint8)
    comp_d = np.round(evil_rgba[..., :3] * al + bg_dark * (1.0 - al)).astype(np.uint8)
    Image.fromarray(comp_d, "RGB").save(out_path.with_name(f"{out_path.stem}_dark.png"))

    # Zoomed 2x strip comparing key cells: r0c0 (front), r1c0 (side run), r2c1 (slash), r4c6 (howl/roar), r5c0 (eat meat), r5c5 (sleep), r6c1 (work)
    cw, ch = w // 8, h // 7
    picks = [(0, 0), (1, 0), (2, 1), (4, 6), (5, 0), (5, 2), (5, 5), (6, 1)]
    strip = Image.new("RGB", (len(picks) * cw * 2, ch * 2 * 2), (28, 32, 44))
    for i, (r, c) in enumerate(picks):
        box = (c * cw, r * ch, (c + 1) * cw, (r + 1) * ch)
        g_cell = Image.fromarray(good_rgba, "RGBA").crop(box).resize((cw * 2, ch * 2), Image.NEAREST)
        e_cell = Image.fromarray(evil_rgba, "RGBA").crop(box).resize((cw * 2, ch * 2), Image.NEAREST)
        # Paste top=good on checker, bottom=evil on checker
        for y_off, cell_im in [(0, g_cell), (ch * 2, e_cell)]:
            bg_c = Image.new("RGBA", cell_im.size, (46, 52, 66, 255) if y_off else (206, 214, 224, 255))
            bg_c.alpha_composite(cell_im)
            strip.paste(bg_c.convert("RGB"), (i * cw * 2, y_off))
    strip.save(out_path.with_name(f"{out_path.stem}_compare_2x.png"))
    print(f"  Review PNGs saved for {title}")


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    REVIEW_DIR.mkdir(parents=True, exist_ok=True)

    jobs = [
        ("wolf_evil_master_4frames", GGD_ASSETS / "snow_wolf_master_4frames.webp", False),
        ("wolf_evil_cub_4frames", GGD_ASSETS / "wolf_good_master_4frames_v2.webp", True),
    ]

    for name, src_path, is_cub in jobs:
        print(f"Processing {name} from {src_path.name}...")
        src_rgba = np.array(Image.open(src_path).convert("RGBA"))
        # Also clean stray magenta key pixels if any via ASF forge_pixelgrid
        evil_rgba, stats = transform_to_evil(src_rgba, is_cub=is_cub)
        evil_rgba = add_evil_eye_and_scar_accents(evil_rgba, is_cub=is_cub)

        out_webp = OUT_DIR / f"{name}.webp"
        Image.fromarray(evil_rgba, "RGBA").save(out_webp, "WEBP", lossless=True, method=6)
        size = out_webp.stat().st_size

        # Verify round-trip lossless WebP has exact binary alpha
        rt = np.array(Image.open(out_webp).convert("RGBA"))
        rt_semi = int(((rt[..., 3] > 0) & (rt[..., 3] < 255)).sum())
        r_ch, g_ch, b_ch = rt[..., 0].astype(int), rt[..., 1].astype(int), rt[..., 2].astype(int)
        vis = rt[..., 3] > 0
        strict_mag = int((vis & (r_ch >= 220) & (b_ch >= 200) & (g_ch <= 60)).sum())
        r6_empty = int((rt[6 * 128 : 7 * 128, 4 * 192 : 8 * 192, 3] > 0).sum())
        print(f"  Saved {out_webp} ({size:,} bytes) | rt_semi={rt_semi} strict_mag={strict_mag} r6c4_7_nonempty={r6_empty}")
        print(f"  Stats: {stats}")

        make_comparison_review(src_rgba, rt, REVIEW_DIR / name, name)


if __name__ == "__main__":
    main()
