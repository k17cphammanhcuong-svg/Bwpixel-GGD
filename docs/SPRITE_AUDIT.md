# Master Sprite Audit Report — Bwpixel-GGD & Bw2pixel-RPG

- **Audit Date**: 2026-12-26
- **Milestone**: M1 (Read-only offline audit via `agent-sprite-forge` v1.0.2)
- **Repos Audited**: `Bwpixel-GGD/assets/` (34 files), `Bw2pixel-RPG/assets/` (38 files)
- **Cross-Repo Parity**: 32 byte-identical files; 2 diverged `.webp` sheets; 4 RPG-only files
- **Python Runtime**: `/tmp/asf-venv/bin/python` — Python `3.12.16`, `numpy==2.5.5`, `pillow==13.0.0`, `scipy==1.18.1`, Pillow WebP support: `True`
- **ASF `forge_doctor.py --host-tools none`**: `overall OK: 0 FAIL, 0 WARN, 10 MISSING (63 ms)` (`EXIT=0`, `deps.numpy [OK]`, `deps.Pillow [OK]`, `deps.scipy [OK]`)
- **Art Generation Route**: `image: codeart2d` (no API keys / local image CLIs — all M2 art must be explicitly disclosed as *"code-drawn via agent-sprite-forge codeart2d (no image model)"*)
- **Visual Crops**: `/tmp/bw-audit-qa/crops/`
- **Ground-Truth Palettes**: `/tmp/bw-audit-qa/palettes.json`

## 1. Executive Summary & Critical Findings

| ID | Repo(s) | Asset / Code | Severity | Classification | Finding |
|---|---|---|---|---|---|
| F1 | RPG | `assets/wolf_good.png` | **HIGH** | **BUG** | 37 strict neon-magenta (`#f828f8`) pixels on outer border/floating specks + 43 stray tiny components + 166 outer-ring spill px (`8.81%`). Zero interior bleed. Safe for exterior key cleanup. |
| F2 | RPG | `js/assets.js:138` (`removeBackground`) | **CRITICAL** | **BUG** | Blindly deletes **ALL** pixels matching `r>135 && b>135 && g<115 && r-g>45 && b-g>45` globally (NOT exterior flood-fill). Would punch transparent holes straight through legitimate purple/magenta glow cores in `boss_void_archmage.png` (528 px) & `enemy_brute.png` (346 px)! |
| F3 | BOTH | `enemies/boss_void_archmage.png`, `enemies/enemy_brute.png` | **INFO** | **INTENTIONAL** | Visual inspection **DEFINITIVELY** confirms: all 528 pink / 12 magenta px in `boss_void_archmage.png` (staff crystal, eyes, robe runes, shoulder/belt gems, spell aura) and all 346 pink / 44 magenta px in `enemy_brute.png` (chest core, shield rune, eyes) are **legitimate art**, NOT background bleed. **MUST NOT strip globally!** |
| F4 | RPG | `assets/snow_wolf_master_4frames.{webp,png}` | **HIGH** | **BUG** | `3072×1792` (3.67 MB `.webp` / 5.13 MB `.png` — ~10× larger than GGD's `1536×896` 377 KB `.webp`). Has `170,884` semi-alpha px (`10.0%`), `92` stray `<25px` islands, and **right-edge clipping** in `r2c1` (`30` px) & `r2c3` (`4` px) crossing/touching cell seam (`sheet_qc boundary_band=248`). |
| F5 | RPG | `assets/wolf_good_master_4frames_v2.{webp,png}` | **HIGH** | **BUG** | `3072×1792` (2.99 MB `.webp` / 4.34 MB `.png` — ~9× larger than GGD's 333 KB `.webp`). Has `138,054` semi-alpha px (`9.5%`), `159` stray `<25px` islands, and **35 loose pink / 1 strict magenta speck** across 16 cells (`r1c1, r1c3, r1c5, r1c7, r3c0, r3c1, r3c3, r3c4, r3c5, r3c7, r4c1, r4c2, r5c0, r5c3, r6c0, r6c3`) stuck right along black paw/snout outlines. |
| F6 | BOTH | `wolf_good_master_4frames_v2.webp` Row 0 (`CUB_UP_L`/`CUB_UP_R`) | **HIGH** | **BUG** | **Mathematically & visually proven L/R mirror swap in code!** `r0c4, r0c5` have head/shoulders on RIGHT (`head_cx - body_cx = +16.3, +22.1`, facing **UP-RIGHT**), while `r0c6, r0c7` face **UP-LEFT** (`-22.1, -16.2`; `r0c5` vs `fliplr(r0c6)` diff=`0.44`!). Yet `Bwpixel-GGD/src/entities/creatureAI.js:58-59` sets `CUB_UP_L=[4,5], CUB_UP_R=[6,7]` and `Bw2pixel-RPG/js/snow_wolf_animator.js:200-201` sets `facing === -1 ? [4, 5] : [6, 7]` — both reversed! (`walk_down` cols `[0,1]`=DOWN-LEFT, `[2,3]`=DOWN-RIGHT are correct.) |
| F7 | BOTH | 12/14 `island/*.png` + RPG `wolf_evil.png` | **MEDIUM** | **BUG** | Thin 1–2 px semi-alpha AA fringes (`680..2,261` px, `3.2%..8.1%`) tinted **dark plum** (`#180818`, `#280828`, `#380828`; e.g., `granary.png` mean RGB `[30.7, 2.2, 28.0]`, `wolf_evil.png` mean RGB `[33.5, 2.1, 32.5]`) from keying black outlines against `#FF00FF`. `matte_qa` flags `7.1%..45.4%` outer-ring spill (`bright_pink_in_ring=0`). `market.png` and `school.png` are already clean binary alpha (`semi=0`). |
| F8 | BOTH | `kraken.webp` & 5 `enemies/*.png` | **MEDIUM** | **BUG** | Semi-alpha AA edges: `kraken.webp` (`5,763` px, `5.4%`), `boss_abyssal_leviathan` (`2,155`), `boss_void_archmage` (`1,748`), `enemy_boss` (`1,706`), `boss_dread_admiral` (`1,593`), `enemy_brute` (`1,143`), `enemy_raider` (`636`). `spill=0%` except `boss_void_archmage` (legitimate glowing purple aura). |
| F9 | BOTH | Wolf Master Sheets Row 6 cols 4–7 & GGD unused rows | **INFO** | **UNUSED** | Row 6 cols 4–7 are **100% empty** on all 4 wolf sheets (`sheet_qc empty_cells` fail). In GGD specifically, **Row 2 cols 4–7** (`attack_up`) and **Row 3 cols 0–7** (`attack_right`/`attack_left`) contain complete, high-quality attack animations unused by GGD. Note `wolf_good` `r2c6` is anatomically awkward (upright bipedal pose) and `r3c1`/`r3c5` have golden mane wisps pasted from `wolf_good.png`. |
| F10 | GGD | `src/systems/world.js` building aspect ratios | **MEDIUM** | **BUG** | Horizontal stretch distortion: `wonder.png` (`135×230`, 0.587) drawn at `88×92` (0.957, **+63%** stretch); `windmill.png` (`148×230`, 0.643) drawn at `78×86` (0.907, **+41%**); `boat.png` (`190×200`, 0.950) drawn at `76×62` (1.226, **+29%**). |
| F11 | RPG | `js/combat.js:2476` (`rival_shadow_wolf`) | **LOW** | **BUG** | Hardcoded vertical anchor `-drawH * 0.92` instead of `-drawH * (243/256)` (`0.9492`), causing ~7 px vertical foot offset relative to the exact `foot_y=242` baseline. |
| F12 | BOTH | `manifest.json` icons | **LOW** | **BUG** | GGD declares `shrine.png` as `192×192` (actual `210×208`) and `wonder.png` as `512×512` (actual `135×230`). RPG declares `altar.png` as `192×192` (actual `233×240`) and `wonder.png` as `512×512` (actual `135×230`). |
| F13 | RPG | `snow_wolf_demo.html:259,261` | **LOW** | **BUG** | References legacy `.png` wolf sheets instead of `.webp`. |
| F14 | BOTH | Unreferenced `assets/` files | **INFO** | **UNUSED** | All **14** `enemies/*.png` files are currently unreferenced by code in both repos (RPG `combat.js` draws procedural fallback enemies). GGD also does not reference `island/tower.png`; RPG does not reference `kraken.webp`. |

## 2. Complete Asset Metrics — `Bwpixel-GGD/assets/` (34 Files)

| File | Dim | Bytes | Semi-α (low/mid/high) | Strict Mag | Loose Pink (b/i) | ASF `matte_qa` Spill% | Stray `<25px` | Clip (T/B/L/R) | Colors | KMS | Status |
|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| `enemies/boss_abyssal_leviathan.png` | 254×256 | 111,871 | 2,155 (6.2%: 238/1226/691) | 0 | 0 (0/0) | 0.00% | 1 (2px) | 4/7/12/6 | 27,277 | 0.00000 | WARN (semi-α AA) |
| `enemies/boss_dread_admiral.png` | 241×256 | 81,831 | 1,593 (5.5%: 161/1131/301) | 0 | 0 (0/0) | 0.11% | 2 (35px) | 12/21/3/4 | 21,807 | 0.22274 | WARN (semi-α AA) |
| `enemies/boss_void_archmage.png` | 213×256 | 90,541 | 1,748 (5.8%: 329/1015/404) | 12 | 528 (85/443) | 35.23% | 12 (132px) | 4/6/5/15 | 22,057 | 0.62866 | INTENTIONAL (magenta/purple art) + semi-α AA |
| `enemies/enemy_boss.png` | 256×248 | 100,738 | 1,706 (5.0%: 156/1057/493) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 5/3/7/7 | 19,900 | 0.08123 | WARN (semi-α AA) |
| `enemies/enemy_brute.png` | 192×177 | 68,965 | 1,143 (5.0%: 269/524/350) | 44 | 346 (0/346) | 0.00% | 0 (0px) | 3/10/10/22 | 15,769 | 0.24634 | INTENTIONAL (magenta/purple art) + semi-α AA |
| `enemies/enemy_devourer.png` | 152×184 | 48,625 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 6/3/7/7 | 10,475 | 0.05791 | CLEAN |
| `enemies/enemy_harpy_raider.png` | 176×192 | 47,302 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 1/3/3/10 | 9,486 | 0.43341 | CLEAN |
| `enemies/enemy_pirate_shaman.png` | 143×184 | 52,305 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 2/15/9/6 | 11,182 | 0.10198 | CLEAN |
| `enemies/enemy_raider.png` | 130×144 | 32,536 | 636 (5.8%: 104/331/201) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 16/13/6/18 | 8,267 | 0.06128 | WARN (semi-α AA) |
| `enemies/rival_bear.png` | 246×256 | 127,222 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 2/6/11/6 | 33,063 | 0.00201 | CLEAN |
| `enemies/rival_crimson_boar.png` | 256×198 | 71,367 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 11/10/2/19 | 14,022 | 0.04206 | CLEAN |
| `enemies/rival_stone_turtle.png` | 256×210 | 93,586 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 23/4/3/8 | 19,975 | 0.00000 | CLEAN |
| `enemies/rival_storm_hawk.png` | 227×256 | 114,506 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 11/3/54/4 | 27,805 | 0.06315 | CLEAN |
| `enemies/rival_tiger.png` | 256×238 | 102,489 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 5 (29px) | 4/10/11/7 | 24,867 | 0.02390 | CLEAN |
| `island/altar.png` | 233×240 | 113,836 | 1,704 (4.4%: 0/0/1704) | 0 | 0 (0/0) | 11.10% | 0 (0px) | 4/7/7/10 | 25,219 | 0.00029 | BUG (dark-plum AA fringe) |
| `island/boat.png` | 190×200 | 57,039 | 1,352 (7.1%: 0/0/1352) | 0 | 0 (0/0) | 23.84% | 0 (0px) | 4/20/5/5 | 14,137 | 0.00314 | BUG (dark-plum AA fringe) |
| `island/granary.png` | 220×199 | 84,247 | 1,211 (4.3%: 0/0/1211) | 0 | 0 (0/0) | 25.61% | 0 (0px) | 4/4/4/3 | 23,437 | 0.01762 | BUG (dark-plum AA fringe) |
| `island/house.png` | 184×200 | 62,721 | 689 (3.2%: 0/0/689) | 0 | 0 (0/0) | 23.51% | 1 (12px) | 2/5/2/5 | 17,973 | 0.00592 | BUG (dark-plum AA fringe) |
| `island/market.png` | 223×220 | 96,460 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.10% | 2 (9px) | 1/3/3/9 | 18,489 | 0.14247 | CLEAN (binary alpha) |
| `island/mine_tunnel.png` | 220×208 | 80,036 | 1,198 (3.9%: 0/0/1198) | 0 | 0 (0/0) | 44.18% | 0 (0px) | 19/11/15/4 | 18,224 | 0.01422 | BUG (dark-plum AA fringe) |
| `island/ore_crystal.png` | 190×176 | 56,754 | 893 (4.3%: 0/0/893) | 0 | 0 (0/0) | 19.03% | 0 (0px) | 5/13/6/8 | 13,013 | 0.00006 | BUG (dark-plum AA fringe) |
| `island/school.png` | 191×220 | 81,144 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 1/3/2/3 | 14,219 | 0.06743 | CLEAN (binary alpha) |
| `island/shrine.png` | 210×208 | 79,405 | 1,225 (4.7%: 0/0/1225) | 0 | 0 (0/0) | 7.13% | 2 (13px) | 4/5/10/8 | 22,440 | 0.00016 | BUG (dark-plum AA fringe) |
| `island/tower.png` | 100×220 | 40,523 | 680 (4.9%: 0/0/680) | 0 | 0 (0/0) | 18.15% | 0 (0px) | 2/32/22/22 | 11,354 | 0.00595 | BUG (dark-plum AA fringe) |
| `island/tree_oak.png` | 210×204 | 71,188 | 1,346 (5.4%: 0/0/1346) | 0 | 0 (0/0) | 25.64% | 0 (0px) | 3/7/3/6 | 21,197 | 0.00000 | BUG (dark-plum AA fringe) |
| `island/tree_pine.png` | 120×210 | 38,524 | 913 (7.3%: 0/0/913) | 0 | 0 (0/0) | 11.80% | 5 (18px) | 3/7/4/2 | 10,068 | 0.00000 | BUG (dark-plum AA fringe) |
| `island/windmill.png` | 148×230 | 64,833 | 1,622 (8.1%: 0/0/1622) | 0 | 0 (0/0) | 45.41% | 0 (0px) | 4/4/3/7 | 16,246 | 0.00312 | BUG (dark-plum AA fringe) |
| `island/wonder.png` | 135×230 | 43,463 | 745 (5.3%: 0/0/745) | 0 | 0 (0/0) | 22.20% | 0 (0px) | 4/3/6/6 | 11,289 | 0.00000 | BUG (dark-plum AA fringe) |
| `island_map.webp` | 1024×576 | 110,806 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 1024/1024/576/576 | 123,050 | 0.00003 | CLEAN (opaque backdrop) |
| `kraken.webp` | 512×512 | 60,870 | 5,763 (5.4%: 1284/663/3816) | 0 | 0 (0/0) | 0.00% | 10 (120px) | 0/0/0/0 | 29,695 | 0.00481 | BUG (semi-α fringe + stray) |
| `snow_wolf_master_4frames.webp` | 1536×896 | 376,898 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 132 (886px) | 0/0/0/0 | 144,374 | 0.00331 | WARN (r6c4-7 empty + stray) |
| `villager_female.png` | 128×160 | 886 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 48/32/0/0 | 14 | 0.00000 | CLEAN (8× exact pixel art) |
| `villager_male.png` | 128×160 | 875 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.00% | 0 (0px) | 48/32/0/0 | 13 | 0.00000 | CLEAN (8× exact pixel art) |
| `wolf_good_master_4frames_v2.webp` | 1536×896 | 332,994 | 0 (0.0%: 0/0/0) | 0 | 0 (0/0) | 0.11% | 143 (872px) | 0/0/0/0 | 65,398 | 0.00218 | WARN (r6c4-7 empty + stray) |

## 3. Delta & RPG-Only Assets — `Bw2pixel-RPG/assets/` (38 Files Total)

32 of 38 files in `Bw2pixel-RPG/assets/` are **byte-identical** to `Bwpixel-GGD/assets/` (verified via SHA-256). The 6 diverged / RPG-only files are:

| File | Dim | Bytes | Semi-α (low/mid/high) | Strict Mag | Loose Pink (b/i) | ASF `matte_qa` Spill% | Stray `<25px` | Clip (T/B/L/R) | Colors | KMS | Status |
|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---|
| `snow_wolf_master_4frames.png` | 3072×1792 | 5,133,566 | 170,884 (10.0%: 45119/27439/98326) | 0 | 0 (0/0) | 0.00% | 92 (1010px) | 0/0/0/0 | 487,537 | 0.00190 | BUG (semi-α + r2c1/r2c3 clip + stray) |
| `snow_wolf_master_4frames.webp` | 3072×1792 | 3,671,960 | 170,884 (10.0%: 45119/27439/98326) | 0 | 0 (0/0) | 0.00% | 92 (1010px) | 0/0/0/0 | 487,537 | 0.00190 | BUG (semi-α + r2c1/r2c3 clip + stray) |
| `wolf_evil.png` | 256×256 | 79,678 | 2,261 (7.1%: 0/24/2237) | 0 | 0 (0/0) | 27.57% | 24 (123px) | 0/0/0/0 | 9,435 | 0.03460 | BUG (dark-plum AA fringe) |
| `wolf_good.png` | 256×256 | 42,557 | 0 (0.0%: 0/0/0) | 37 | 37 (37/0) | 8.81% | 43 (154px) | 0/0/0/0 | 37 | 0.00000 | BUG (37 border magenta + 43 stray) |
| `wolf_good_master_4frames_v2.png` | 3072×1792 | 4,341,404 | 138,054 (9.5%: 36834/22560/78660) | 1 | 35 (27/8) | 0.40% | 159 (1194px) | 0/0/0/0 | 191,753 | 0.00222 | BUG (semi-α + 35 pink specks + stray) |
| `wolf_good_master_4frames_v2.webp` | 3072×1792 | 2,987,540 | 138,054 (9.5%: 36834/22560/78660) | 1 | 35 (27/8) | 0.40% | 159 (1194px) | 0/0/0/0 | 191,753 | 0.00222 | BUG (semi-α + 35 pink specks + stray) |

## 4. Outer-Ring Spill Color Diagnosis (`matte_qa` vs Visual Reality)

`forge_matte.matte_qa(..., key=[255,0,255])` computes `outer_ring_spill_fraction` for outer-ring pixels with dominance > `20.0` and balanced `R,B` (`balance >= SPILL_HUE_BALANCE`). Sampling the actual RGB values of flagged pixels proves **TWO distinct defect classes**:

| Asset | Ring px | Flagged px (%) | Bright Pink in Ring | Mean RGB | Med/Max Dom | Top Quantized Hexes | Diagnosis |
|---|---:|---:|---:|---|---:|---|---|
| `RPG wolf_evil.png` | 1839 | 507 (27.57%) | 0 | `[33.5, 2.1, 32.5]` | 25.0/67.0 | `#180818`(248), `#180828`(111), `#280828`(67) | **DARK-PLUM AA HALO** (black outline blended w/ `#FF00FF`) |
| `RPG wolf_good.png` | 1884 | 166 (8.81%) | 82 | `[157.2, 57.5, 151.9]` | 49.0/205.0 | `#480868`(77), `#f888a8`(47), `#f828f8`(35) | **REAL MAGENTA BLEED** (`#f828f8` / `#f888a8` border specks) |
| `GGD boss_void_archmage.png` | 1740 | 613 (35.23%) | 35 | `[169.9, 127.3, 198.5]` | 41.0/102.0 | `#e8b8f8`(103), `#8858a8`(24), `#a888c8`(24) | **INTENTIONAL** glowing purple spell aura & crystal |
| `GGD enemy_brute.png` | 1023 | 0 (0.00%) | 0 | — | — | — | Clean |
| `GGD island/windmill.png` | 1284 | 583 (45.40%) | 0 | `[49.1, 11.6, 37.7]` | 25.0/40.0 | `#280818`(122), `#280828`(116), `#180818`(90) | **DARK-PLUM AA HALO** (black outline blended w/ `#FF00FF`) |
| `GGD island/mine_tunnel.png` | 919 | 406 (44.18%) | 0 | `[40.5, 12.3, 45.5]` | 25.0/75.0 | `#180828`(91), `#280828`(84), `#180818`(58) | **DARK-PLUM AA HALO** (black outline blended w/ `#FF00FF`) |
| `GGD island/granary.png` | 937 | 240 (25.61%) | 0 | `[30.7, 2.2, 28.0]` | 24.0/47.0 | `#180818`(143), `#280818`(46), `#280828`(26) | **DARK-PLUM AA HALO** (black outline blended w/ `#FF00FF`) |
| `GGD island/house.png` | 570 | 134 (23.51%) | 0 | `[34.6, 7.6, 32.9]` | 24.0/37.0 | `#180818`(81), `#280818`(18), `#280828`(15) | **DARK-PLUM AA HALO** (black outline blended w/ `#FF00FF`) |
| `GGD island/boat.png` | 1074 | 256 (23.84%) | 1 | `[44.4, 8.8, 34.1]` | 25.0/42.0 | `#180818`(80), `#280818`(59), `#280828`(39) | **DARK-PLUM AA HALO** (black outline blended w/ `#FF00FF`) |
| `GGD island/altar.png` | 1351 | 150 (11.10%) | 0 | `[31.4, 7.0, 32.6]` | 23.0/31.0 | `#180818`(74), `#280828`(42), `#180828`(11) | **DARK-PLUM AA HALO** (black outline blended w/ `#FF00FF`) |
| `GGD island/shrine.png` | 982 | 70 (7.13%) | 0 | `[32.9, 9.1, 39.9]` | 23.0/41.0 | `#180818`(45), `#180828`(13), `#280828`(5) | **DARK-PLUM AA HALO** (black outline blended w/ `#FF00FF`) |
| `GGD island/wonder.png` | 590 | 131 (22.20%) | 0 | `[61.0, 33.8, 59.4]` | 24.0/34.0 | `#180818`(23), `#280828`(12), `#381838`(11) | **DARK-PLUM AA HALO** (black outline blended w/ `#FF00FF`) |
| `GGD island/tree_oak.png` | 1014 | 260 (25.64%) | 0 | `[30.1, 4.4, 33.5]` | 24.0/40.0 | `#180818`(119), `#180828`(54), `#280828`(47) | **DARK-PLUM AA HALO** (black outline blended w/ `#FF00FF`) |

## 5. ASF `pixel_qa.py --detect-grid` Results

| Asset | Status | `partial_alpha` | Grid Status | Detected Period / Uniformity |
|---|---|---:|---|---|
| `altar` | **fail** | 1704 | warn | periods=`[24]`, score=`0.006`, unif=`0.0` |
| `boat` | **fail** | 1352 | warn | periods=`[24]`, score=`0.008`, unif=`0.0` |
| `boss_void_archmage` | **fail** | 1748 | warn | periods=`[24]`, score=`0.005`, unif=`0.0` |
| `enemy_brute` | **fail** | 1143 | warn | periods=`[24]`, score=`0.006`, unif=`0.0` |
| `house` | **fail** | 689 | warn | periods=`[24]`, score=`0.006`, unif=`0.0` |
| `kraken` | **fail** | 5763 | warn | periods=`[13]`, score=`0.073`, unif=`0.006` |
| `market` | **warn** | 0 | warn | periods=`[24]`, score=`0.003`, unif=`0.0` |
| `school` | **warn** | 0 | warn | periods=`[24]`, score=`0.005`, unif=`0.0` |
| `shrine` | **fail** | 1225 | warn | periods=`[24]`, score=`0.005`, unif=`0.0` |
| `villager_female` | **pass** | 0 | pass | periods=`[8]`, score=`1.0`, unif=`1.0` |
| `villager_male` | **pass** | 0 | pass | periods=`[8]`, score=`1.0`, unif=`1.0` |
| `windmill` | **fail** | 1622 | warn | periods=`[24]`, score=`0.005`, unif=`0.0` |
| `wolf_evil` | **fail** | 2261 | warn | periods=`[4]`, score=`0.022`, unif=`0.309` |
| `wolf_good` | **warn** | 0 | warn | periods=`[24]`, score=`0.007`, unif=`0.0` |
| `wonder` | **fail** | 745 | warn | periods=`[24]`, score=`0.012`, unif=`0.0` |

Key insight: **ONLY `villager_male.png` & `villager_female.png` pass `pixel_qa.py --detect-grid` with 100% perfection** (`period=8, score=1.0, uniformity=1.0, partial_alpha=0` → exact `16×20` logical pixels upscaled `8×` to `128×160`!). All other sprites (`island/*.png`, `kraken.webp`, `wolf_*`, `enemies/*.png`) are painted/AI hi-bit art without a strict uniform integer pixel grid (`min_uniformity=0.0`).

## 6. Wolf Master Sheet (`8×7`) Deep Audit & `sheet_qc.py`

### 6.1 `sheet_qc.py spill` Results

| Sheet | Status | Failed Checks | Warnings |
|---|---|---|---|
| `ggd_snow_wolf_spill` | **fail** | `empty_cells`=[[6, 4], [6, 5], [6, 6], [6, 7]] | `boundary_band`=18, `safe_frame`=52 |
| `ggd_wolf_good_spill` | **fail** | `empty_cells`=[[6, 4], [6, 5], [6, 6], [6, 7]] | `safe_frame`=52 |
| `rpg_snow_wolf_spill` | **fail** | `empty_cells`=[[6, 4], [6, 5], [6, 6], [6, 7]] | `boundary_band`=248, `safe_frame`=52, `faint_specks`={'floor_px': 14461, 'detached_components': 10} |
| `rpg_wolf_good_spill` | **fail** | `empty_cells`=[[6, 4], [6, 5], [6, 6], [6, 7]] | `safe_frame`=52, `faint_specks`={'floor_px': 11053, 'detached_components': 8} |

### 6.2 Per-Row Foot Anchor, Centroid Drift & Cell Clipping

#### `ggd_snow_wolf_webp` (`1536×896`, cell `192×128`)

| Row | Non-Empty | Centroid X Span (px) | Foot CX Span (px) | Foot Y Range | Foot Y Span |
|---:|---:|---:|---:|---|---:|
| 0 | 8/8 | 15.2 | 30.5 | `[121, 121]` | 0 |
| 1 | 8/8 | 17.3 | 53.3 | `[120, 121]` | 1 |
| 2 | 8/8 | 24.7 | 47.5 | `[121, 121]` | 0 |
| 3 | 8/8 | 27.4 | 48.9 | `[121, 121]` | 0 |
| 4 | 8/8 | 2.1 | 4.9 | `[121, 121]` | 0 |
| 5 | 8/8 | 14.3 | 32.3 | `[121, 121]` | 0 |
| 6 | 4/8 | 6.2 | 12.7 | `[121, 121]` | 0 |

- **Empty cells**: `r6c4, r6c5, r6c6, r6c7` (4 cells)
- **Clipped cells**: None
- **Magenta/Pink cells**: None

#### `ggd_wolf_good_webp` (`1536×896`, cell `192×128`)

| Row | Non-Empty | Centroid X Span (px) | Foot CX Span (px) | Foot Y Range | Foot Y Span |
|---:|---:|---:|---:|---|---:|
| 0 | 8/8 | 23.6 | 53.2 | `[120, 121]` | 1 |
| 1 | 8/8 | 18.2 | 134.0 | `[120, 121]` | 1 |
| 2 | 8/8 | 31.5 | 55.5 | `[120, 121]` | 1 |
| 3 | 8/8 | 9.6 | 74.8 | `[120, 121]` | 1 |
| 4 | 8/8 | 8.4 | 5.0 | `[120, 120]` | 0 |
| 5 | 8/8 | 6.7 | 27.2 | `[120, 121]` | 1 |
| 6 | 4/8 | 2.4 | 7.4 | `[120, 121]` | 1 |

- **Empty cells**: `r6c4, r6c5, r6c6, r6c7` (4 cells)
- **Clipped cells**: None
- **Magenta/Pink cells**: None

#### `rpg_snow_wolf_webp` (`3072×1792`, cell `384×256`)

| Row | Non-Empty | Centroid X Span (px) | Foot CX Span (px) | Foot Y Range | Foot Y Span |
|---:|---:|---:|---:|---|---:|
| 0 | 8/8 | 30.6 | 63.2 | `[242, 242]` | 0 |
| 1 | 8/8 | 34.4 | 116.0 | `[242, 242]` | 0 |
| 2 | 8/8 | 49.5 | 95.5 | `[242, 242]` | 0 |
| 3 | 8/8 | 59.6 | 99.0 | `[242, 242]` | 0 |
| 4 | 8/8 | 4.1 | 10.6 | `[242, 242]` | 0 |
| 5 | 8/8 | 28.9 | 76.3 | `[242, 242]` | 0 |
| 6 | 4/8 | 11.9 | 25.6 | `[242, 242]` | 0 |

- **Empty cells**: `r6c4, r6c5, r6c6, r6c7` (4 cells)
- **Clipped cells**: `r2c1` right=30px, `r2c3` right=4px
- **Magenta/Pink cells**: None

#### `rpg_wolf_good_webp` (`3072×1792`, cell `384×256`)

| Row | Non-Empty | Centroid X Span (px) | Foot CX Span (px) | Foot Y Range | Foot Y Span |
|---:|---:|---:|---:|---|---:|
| 0 | 8/8 | 47.0 | 107.6 | `[242, 242]` | 0 |
| 1 | 8/8 | 35.8 | 271.2 | `[242, 242]` | 0 |
| 2 | 8/8 | 62.6 | 113.9 | `[242, 242]` | 0 |
| 3 | 8/8 | 19.0 | 191.6 | `[242, 242]` | 0 |
| 4 | 8/8 | 16.6 | 7.9 | `[242, 242]` | 0 |
| 5 | 8/8 | 13.0 | 39.0 | `[242, 242]` | 0 |
| 6 | 4/8 | 4.8 | 14.5 | `[242, 242]` | 0 |

- **Empty cells**: `r6c4, r6c5, r6c6, r6c7` (4 cells)
- **Clipped cells**: None
- **Magenta/Pink cells**: `r1c1`(m=0,p=1), `r1c3`(m=0,p=1), `r1c5`(m=0,p=1), `r1c7`(m=0,p=1), `r3c0`(m=0,p=2), `r3c1`(m=0,p=5), `r3c3`(m=0,p=1), `r3c4`(m=0,p=2), `r3c5`(m=0,p=5), `r3c7`(m=0,p=1), `r4c1`(m=0,p=1), `r4c2`(m=0,p=3), `r5c0`(m=0,p=5), `r5c3`(m=1,p=2), `r6c0`(m=0,p=2), `r6c3`(m=0,p=2)

### 6.3 `sheet_qc.py frames` Highlights (4-Frame Action Strips)

| Strip | Status | `torso_drift` (px) | Notes |
|---|---|---:|---|
| `frames_ggd_good_attack_down` | **fail** | 23.34 |  |
| `frames_ggd_good_sleep` | **warn** | 0.5 | Expected: curled pose, no alternating legs |
| `frames_ggd_good_walk_down` | **fail** | 51.51 | High drift caused by cols 0–1 (DOWN-LEFT) vs cols 2–3 (DOWN-RIGHT) facing split |
| `frames_ggd_good_walk_right` | **fail** | 17.13 |  |
| `frames_ggd_good_work` | **fail** | 3.34 | Expected: tool/anvil shifts silhouette |
| `frames_ggd_snow_attack_down` | **warn** | 10.88 |  |
| `frames_ggd_snow_sleep` | **fail** | 4.84 | Expected: curled pose, no alternating legs |
| `frames_ggd_snow_walk_down` | **warn** | 3.92 |  |
| `frames_ggd_snow_walk_right` | **warn** | 12.39 |  |
| `frames_ggd_snow_work` | **fail** | 11.93 | Expected: tool/anvil shifts silhouette |
| `frames_rpg_good_attack_down` | **fail** | 46.37 |  |
| `frames_rpg_good_sleep` | **warn** | 0.45 | Expected: curled pose, no alternating legs |
| `frames_rpg_good_walk_down` | **fail** | 103.55 | High drift caused by cols 0–1 (DOWN-LEFT) vs cols 2–3 (DOWN-RIGHT) facing split |
| `frames_rpg_good_walk_right` | **fail** | 33.74 |  |
| `frames_rpg_good_work` | **fail** | 6.35 | Expected: tool/anvil shifts silhouette |
| `frames_rpg_snow_attack_down` | **warn** | 22.88 |  |
| `frames_rpg_snow_sleep` | **fail** | 9.31 | Expected: curled pose, no alternating legs |
| `frames_rpg_snow_walk_down` | **warn** | 6.88 |  |
| `frames_rpg_snow_walk_right` | **warn** | 24.29 |  |
| `frames_rpg_snow_work` | **fail** | 23.61 | Expected: tool/anvil shifts silhouette |

### 6.4 Pose Catalog of `8×7` Wolf Master Sheets (Visually Verified)

| Row & Cols | `snow_wolf_master_4frames` (2-Legged Warrior) | `wolf_good_master_4frames_v2` (4-Legged Cub) | GGD Usage | RPG Usage |
|---|---|---|---|---|
| `r0 c0..3` | Front walk straight toward camera (wagging tail) | **DOWN-LEFT** walk (`c0,c1`) & **DOWN-RIGHT** walk (`c2,c3`) | Used | Used |
| `r0 c4..7` | Back walk straight away from camera | **UP-RIGHT** walk (`c4,c5`, `head-body=+16.3/+22.1`) & **UP-LEFT** (`c6,c7`, `-22.1/-16.2`) — **BUG: L/R swapped in both repos!** | Used | Used |
| `r1 c0..3` | Side walk RIGHT (clean 4-frame) | Side RIGHT (`c0`=full gallop, `c1..3`=calm walk) | Used | Used |
| `r1 c4..7` | Side walk LEFT (mirror) | Side LEFT (mirror: `c4`=gallop, `c5..7`=calm) | Used | Used |
| `r2 c0..3` | Front cyan slash (`c1,c2` wide arcs; RPG `c1` clips 30px right, `c3` 4px right) | Front crescent paw slash | Used | Used |
| `r2 c4..7` | Back cyan lightning burst (`c5` left arc, `c6` twin burst) | Rear-3/4 attack (**`c6` looks oddly upright/bipedal**; RPG skips `c6`→`[4,5,7]`) | **UNUSED** | Used (`attack_up`) |
| `r3 c0..3` | Side RIGHT cyan claw slash combo | Side RIGHT lunge (**`c1` has golden wisps pasted from `wolf_good.png`**) | **UNUSED** | Used (`attack_right`) |
| `r3 c4..7` | Side LEFT cyan claw slash combo (mirror) | Side LEFT lunge (**`c5` mirror of `c1` w/ golden wisps**) | **UNUSED** | Used (`attack_left`) |
| `r4 c0..3` | Thinking/scratching head w/ `?` (`c3` shrug) | Curious w/ `?` (`c2` is cute sitting ear-scratch pose; skipped in `wonder`) | Used | Used |
| `r4 c4..7` | Electric cyan roar/power-up (`c6` peak blaze) | Electric cyan howl/roar (`c5,c6` head thrown back) | Used | Used |
| `r5 c0..3` | Eating giant meat bone (`c3` lick lips) | Eating meat bone (`c2` blushing w/ hearts) | Used | Used |
| `r5 c4..7` | Sleeping curled up w/ `zZz` bubbles | Sleeping curled up w/ cyan `zZz` | Used | Used |
| `r6 c0..3` | Blacksmithing: hammering cyan anvil | Holding pickaxe in mouth mining cyan crystal | Used | Used |
| `r6 c4..7` | **EMPTY (transparent)** | **EMPTY (transparent)** | Empty | Empty |

## 7. Ground-Truth Palettes & Specs for M2 (`/tmp/bw-audit-qa/palettes.json`)

- **`villager_male.png`**: `128×160` = exact **`16×20` logical pixels @ `8×` scale**, `13` exact colors, binary alpha, anchor `(64, 160)`. Exact character pixel grid exported in `palettes.json` (`exact_sprites.villager_male.logical_grid`).
- **`villager_female.png`**: `128×160` = exact **`16×20` logical pixels @ `8×` scale**, `14` exact colors, binary alpha, anchor `(64, 160)`. Exact character pixel grid exported in `palettes.json` (`exact_sprites.villager_female.logical_grid`).
- **Wolf Master Sheets**:
  - GGD target: `1536×896` (`8×7`, cell `192×128`), `foot_pad_ratio = 13/256` (`foot_y = 121`).
  - RPG source: `3072×1792` (`8×7`, cell `384×256`), `foot_pad_px = 13` (`foot_y = 242` exact bottom pixel, anchor `243`).
  - Top palettes extracted via PIL MEDIANCUT (`k=16`) for `snow_wolf_master_4frames`, `wolf_good_master_4frames_v2`, `wolf_evil.png`, and `island/{house,shrine,altar,granary}.png`.

## 8. Concrete Remediation Recipes for M2 / M3 / M4

### 8.1 Sprite Cleanup Recipes (Art-Preserving)
1. **`Bw2pixel-RPG/assets/wolf_good.png`** (F1): Do **NOT** touch interior fur/aura. Run `forge_pixelgrid.drop_key_near(rgba, [255,0,255])` + exterior flood-fill removal of border magenta clusters (`r>=180, b>=130, r-g>=70, b-g>=50` connected to transparent background) + `remove_islands(rgba, smallest=8)` to clear stray floating specks without harming the wolf silhouette or golden wisps.
2. **`Bw2pixel-RPG/assets/wolf_evil.png` & 12 affected `island/*.png` & `kraken.webp`** (F7, F8):
   - Convert semi-alpha AA edge pixels to crisp binary alpha (`alpha >= 128 ? 255 : 0` — test threshold `112..128` visually so thin windmill blades & boat rigging do NOT break!).
   - For outer-ring dark-plum halo pixels (`#180818`, `#280828`, `#380828` where `R-G >= 18 && B-G >= 18 && max(R,B) <= 90`), desaturate/neutralize toward dark charcoal outline (e.g., `(luma, luma, luma)` or `forge_matte.despill(..., mode='edge', radius=1)`) — preserving all bright gold/cyan/red/green art colors!
3. **RPG `snow_wolf_master_4frames.webp` & `wolf_good_master_4frames_v2.webp`** (F4, F5):
   - Clean the 35 pink/magenta specks in `wolf_good_master_4frames_v2` via exterior-only magenta cleanup (`border`-connected or distance `<= 2` px from transparent background — preserves `r5c2` blush/hearts!).
   - Remove faint detached specks (`< 12` px) inside empty margins via `remove_islands` (skipping intentional `zZz` / `?` / spark clusters near head!).
   - Fix `r2c1` (30px right clip) & `r2c3` (4px right clip) in `snow_wolf_master_4frames` by shifting those frames slightly left within cell `384×256` (or padding/shrinking the arc 3–6% inside `r2c1`/`r2c3`) so zero pixels cross cell seams.
   - Re-encode crisp binary-alpha `.webp` (lossless or high-quality WebP, matching GGD's compact `~330–400 KB` or clean `1536×896` if shared) and sync `.png` fallbacks or update `snow_wolf_demo.html` to `.webp`.
4. **`enemies/boss_void_archmage.png` & `enemies/enemy_brute.png`** (F3):
   - **DO NOT** run magenta removal on interior pixels! Only threshold exterior semi-alpha AA fringes (optional) while preserving 100% of purple/magenta crystals, cores, runes, and eyes.
5. **M2 New Art Generation** (no image APIs available):
   - Author `wolf_good_actions.webp`, `wolf_evil_actions.webp`, `wolf_evil_master_4frames.webp` (plus optional `wolf_evil_cub_4frames.webp` derived from cleaned `wolf_good_master` using `wolf_evil.png` palette), `villager_male_sheet.png`, `villager_female_sheet.png`, and `sanctuary_well.png` using `agent-sprite-forge` `codeart2d` / offline pixel pipeline.
   - Strictly enforce `partial_alpha == 0`, zero magenta bleed, bottom-center anchor, uniform cell grid, and explicit provenance note: *"code-drawn via agent-sprite-forge codeart2d (no image model)"*.

### 8.2 Code-Side Fixes Required in M3 (GGD) & M4 (RPG)
- **M3 (`Bwpixel-GGD`)**:
  - `src/entities/creatureAI.js:58-59`: swap `CUB_UP_L = [6, 7]`, `CUB_UP_R = [4, 5]` (fixes proven Row 0 L/R mirror bug!).
  - `src/systems/world.js`: fix `wonder`, `windmill`, and `boat` `renderW`/`renderH` to preserve native PNG aspect ratios (`135×230`, `148×230`, `190×200`).
  - `manifest.json`: update icon `sizes` to match actual PNG dimensions (or generate crisp `192×192` & `512×512` icons).
  - Bump `sw.js` cache version & `?v=` query strings after sprite updates.
- **M4 (`Bw2pixel-RPG`)**:
  - `js/assets.js:138`: replace global magenta pixel deletion with **exterior flood-fill** from canvas border (protecting interior purple/magenta art in `boss_void_archmage` & `enemy_brute`!).
  - `js/snow_wolf_animator.js:200-201`: swap `walk_up` cols to `facing === -1 ? [6, 7] : [4, 5]` (fixes proven Row 0 L/R mirror bug!).
  - `js/combat.js:2476`: change `rival_shadow_wolf` vertical anchor from `-drawH * 0.92` to `-drawH * (243 / 256)`.
  - `snow_wolf_demo.html:259,261`: switch `.png` to `.webp`.
  - `manifest.json`: fix icon `sizes`.
  - Bump `sw.js` cache version & `?v=` query strings.


## M3 Remediation & Integration Summary

- **Milestone**: M3 (`Bwpixel-GGD`)
- **Completion Date**: 2026-12-26
- **Art Generation Provenance**: All newly added sprites are authored strictly offline via `agent-sprite-forge` v1.0.2 (`codeart2d` PixelSpec for action sheets, villager sheets, and sanctuary wells; `forge_palette` OKLab+HSV transform for Evil wolf master/cub sheets) — **no image model APIs used**. Full SHA-256 & metadata index stored in `tools/art/art_manifest.json`.
- **Untouched Assets Verified**:
  - `assets/enemies/boss_void_archmage.png` (SHA-256 prefix `e51cb38e937251da`) — interior purple/magenta art 100% preserved.
  - `assets/enemies/enemy_brute.png` (SHA-256 prefix `12cad57dd0ff0846`) — interior purple/magenta art 100% preserved.
  - `assets/villager_male.png` (`2791199fe861fada`) & `assets/villager_female.png` (`2a340efdb1c3d37f`) — preserved intact as single-frame fallbacks.

### Before / After Sprite Cleanup Metrics

| Asset | Dim | Semi-α (Before → After) | ASF `partial_alpha` | Outer-Ring Spill% (Before → After) | Bytes (Before → After) |
|---|---|---:|---:|---:|---:|
| `assets/kraken.webp` | 512×512 | 5,763 → **0** | **0** | 0.00% → **0.000%** | 60,870 → 56,122 |
| `assets/wolf_good_master_4frames_v2.webp` | 1536×896 | 0 → **0** | **0** | 0.115% → **0.033%** (`r5c2` preserved) | 332,994 → 347,214 |
| `assets/island/altar.png` | 233×240 | 1,704 → **0** | **0** | 11.10% → **0.000%** | 113,836 → 109,167 |
| `assets/island/boat.png` | 190×200 | 1,352 → **0** | **0** | 23.84% → **0.186%** | 57,039 → 52,639 |
| `assets/island/granary.png` | 220×199 | 1,211 → **0** | **0** | 25.61% → **0.000%** | 84,247 → 80,823 |
| `assets/island/house.png` | 184×200 | 689 → **0** | **0** | 23.51% → **0.000%** | 62,721 → 60,241 |
| `assets/island/mine_tunnel.png` | 220×208 | 1,198 → **0** | **0** | 44.18% → **0.109%** | 80,036 → 75,913 |
| `assets/island/ore_crystal.png` | 190×176 | 893 → **0** | **0** | 19.03% → **0.000%** | 56,754 → 54,291 |
| `assets/island/shrine.png` | 210×208 | 1,225 → **0** | **0** | 7.13% → **0.305%** | 79,405 → 75,611 |
| `assets/island/tower.png` | 100×220 | 680 → **0** | **0** | 18.15% → **0.000%** | 40,523 → 38,232 |
| `assets/island/tree_oak.png` | 210×204 | 1,346 → **0** | **0** | 25.64% → **0.000%** | 71,188 → 66,850 |
| `assets/island/tree_pine.png` | 120×210 | 913 → **0** | **0** | 11.80% → **0.000%** | 38,524 → 35,159 |
| `assets/island/windmill.png` | 148×230 | 1,622 → **0** | **0** | 45.40% → **0.389%** | 64,833 → 59,703 |
| `assets/island/wonder.png` | 135×230 | 745 → **0** | **0** | 22.20% → **0.000%** | 43,463 → 40,598 |

Note: `kraken.webp` and `wolf_good_master_4frames_v2.webp` were re-encoded with WebP `quality=94, alpha_quality=100, method=6` to preserve exact binary alpha (`semi=0`) while keeping file sizes compact. All 12 `island/*.png` were visually checked before/after (windmill blade lattice, boat rigging, lantern, wonder runes, tower crystal, and house chimney smoke fully intact).

### Newly Integrated M2 Assets (`tools/art/art_manifest.json`)

- `assets/wolf_good_actions.webp` (`768×640`, 4×5, `semi=0`, `strictMag=0`) — rows: `sit`, `run`, `cast`, `slapped`, `petted` (intentional `#ff5d8f` hearts/blush/tongue preserved).
- `assets/wolf_evil_actions.webp` (`768×640`, 4×5, `semi=0`, `strictMag=0`) — distinct obsidian/crimson Evil Wolf design.
- `assets/wolf_evil_master_4frames.webp` (`1536×896`, 8×7, `semi=0`, `strictMag=0`) — 2-legged Evil Wolf Master (Lv 7–10 / `twoLegged`).
- `assets/wolf_evil_cub_4frames.webp` (`1536×896`, 8×7, `semi=0`, `strictMag=0`) — 4-legged Evil Wolf Cub (`fourLegged`).
- `assets/villager_male_sheet.png` (`512×640`, 4×4, `semi=0`, `strictMag=0`) — rows: `idle`, `walk`, `work`, `pray`.
- `assets/villager_female_sheet.png` (`512×640`, 4×4, `semi=0`, `strictMag=0`) — rows: `idle`, `walk`, `work`, `pray`.
- `assets/island/sanctuary_well.png` (`192×192`, `semi=0`, `strictMag=0`) — Sacred Village Well landmark (Good/Neutral).
- `assets/island/sanctuary_well_evil.png` (`192×192`, `semi=0`, `strictMag=0`) — Corrupted Village Well variant when `alignment <= -25`.

### Code-Side Fixes & Wiring

- `src/entities/creatureAI.js`:
  - Swapped `CUB_UP_L = [6, 7]` and `CUB_UP_R = [4, 5]` (fixes proven Row 0 `walk_up` L/R mirror swap bug).
  - Fixed 2-legged `snow_wolf` Row 0 down/up walk cycling (`ADULT_DOWN_L = [0, 1]`, `ADULT_DOWN_R = [2, 3]`, `ADULT_UP_WALK = [4, 5, 6]`, skipping mirrored `r0c7`) to prevent mid-walk tail/body flip pops.
  - Wired Evil master/cub sheets when `alignment <= -25 || arch === CREATURE_ARCHETYPE.TYRANT`.
  - Wired `wolf_good_actions` / `wolf_evil_actions` (`sit`, `run`, `cast`, `slapped`, `petted`, `anchorY=121/128`, right-authored with horizontal flip for left-facing, `imageSmoothingEnabled=false`, fallback to master sheets).
- `src/entities/villagerAI.js`: Sliced 4×4 `villager_male_sheet` / `villager_female_sheet` (`0=idle`, `1=walk`, `2=work`, `3=pray`) with `Math.round` draw coords, `imageSmoothingEnabled=false`, and fallback to single-frame sprites.
- `src/systems/world.js`:
  - Fixed aspect-ratio stretch on `boat` (`76×62` → `72×76`, `-0.28%`), `windmill` (`78×86` → `62×96`, `+0.37%`), and `wonder` (`88×92` → `64×109`, `+0.03%`), including save-load normalization.
  - Rendered `sanctuary_well` / `sanctuary_well_evil` (`60×60`, `0.00%` distortion) at `(886, 392)` in the Y-sorted draw pass without altering `gameState.world.buildings` or `computeLandmarkBonuses` (`landmarksTotal === 8`).
- `manifest.json`: Updated icon `sizes` to actual PNG dimensions (`shrine.png`: `210x208`, `wonder.png`: `135x230`).
- `src/main.js` & `sw.js`: Registered all new keys with `?v=` cache-bust queries and bumped `CACHE_NAME` to `bw2-pixel-ggd-v5`.

### Verification Results

- `npm run lint`: **exit 0**
- `npm test`: **15/15 pass** (0 fail)
- `node --check sw.js` & all edited JS files: **exit 0**
- ASF `pixel_qa.py` + `matte_qa`: all 14 cleaned assets report `semi=0`, `partial_alpha=0`, `spill <= 0.389%`.
