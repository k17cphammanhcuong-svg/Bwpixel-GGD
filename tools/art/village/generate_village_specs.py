#!/usr/bin/env python3
"""Generate codeart2d.pixelspec.v1 specs for M2b Village Art Pack and render via ASF render_pixelspec.py.

Provenance: code-drawn via agent-sprite-forge codeart2d (no image model).
All villagers strictly reuse the exact 16x20 logical grids and palettes from /tmp/bw-audit-qa/palettes.json.
"""

from __future__ import annotations

import hashlib
import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ASF_SCRIPTS = Path("/home/antigravity/k17cphammanhcuong-svg/agent-sprite-forge/skills/codeart2d/scripts")
RENDER_PIXELSPEC = ASF_SCRIPTS / "render_pixelspec.py"
PIXEL_QA = ASF_SCRIPTS / "pixel_qa.py"

PALETTES_JSON = Path("/tmp/bw-audit-qa/palettes.json")
SOURCE_DIR = Path("/tmp/bw-art-pack/source/village")
OUT_DIR = Path("/tmp/bw-art-pack/village")
RENDER_WORK = SOURCE_DIR / "_rendered"
REVIEW_DIR = Path("/tmp/bw-audit-qa/m2_review")

GGD_ASSETS = Path("/home/antigravity/k17cphammanhcuong-svg/Bwpixel-GGD/assets")
PROVENANCE = "code-drawn via agent-sprite-forge codeart2d (no image model)"


def assert_grid(rows: list[str], w: int, h: int, palette: dict[str, str], label: str) -> list[str]:
    if len(rows) != h:
        raise ValueError(f"{label}: expected {h} rows, got {len(rows)}")
    valid = set(palette.keys()) | {".", " "}
    for y, r in enumerate(rows):
        if len(r) != w:
            raise ValueError(f"{label} row {y}: expected len {w}, got {len(r)}: {r!r}")
        bad = set(r) - valid
        if bad:
            raise ValueError(f"{label} row {y}: invalid palette chars {sorted(bad)}: {r!r}")
    return [r.replace(" ", ".") for r in rows]


def build_villager_male_spec(palettes_data: dict) -> dict:
    """16x20 male villager using strictly the exact 13-color palette & Frame 0 from palettes.json."""
    info = palettes_data["exact_sprites"]["villager_male"]["logical_grid"]
    palette = info["legend"]
    base = info["rows"]

    # Legend reminder:
    # A #221816 outline   B #76482c hair      C #54301c hair_dk
    # D #f6cea8 skin      E #201a1e eye       F #dba67e skin_sh
    # G #72bed4 tunic_hi  H #408ea8 tunic     I #623e24 belt
    # J #f2cc56 gold      K #484252 pants     L #34303e pants_dk
    # M #4c3020 boots

    frames_rows: dict[str, list[str]] = {
        # --- Row 0: idle ---
        "idle_0": list(base),  # EXACT match to original villager_male.png
        "idle_1": [  # Breath bob 1px down (legs squash slightly, feet planted at y=19)
            "................",
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBBBBBBA...",
            "...ACDDDDDDCA...",
            "...ADDDDDDDDA...",
            "...ADEDDDDEDA...",
            "...ADDDDDDDDA...",
            "....AFFFFFFA....",
            "...AAGGHHGGAA...",
            "..AGHHHHHHHHGA..",
            "..ADAHHHHHHADA..",
            "...AAHHHHHHAA...",
            "....AIIJJIIA....",
            "....AHHHHHHA....",
            "....AKKAAKKA....",
            "....ALKAALKA....",
            "....AMMAAMMA....",
            "....AMMAAMMA....",
            ".....AA..AA.....",
        ],
        "idle_2": [  # Blink eyes closed + slight relaxed shoulder
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBBBBBBA...",
            "...ACDDDDDDCA...",
            "...ADDDDDDDDA...",
            "...ADADDDDADA...",  # eyes closed line
            "...ADDDDDDDDA...",
            "....AFFFFFFA....",
            "...AAGGHHGGAA...",
            "..AGHHHHHHHHGA..",
            "..ADAHHHHHHADA..",
            "...AAHHHHHHAA...",
            "....AIIJJIIA....",
            "....AHHHHHHA....",
            "....AKKKKKKA....",
            "....AKKAAKKA....",
            "....ALKAALKA....",
            "....AMMAAMMA....",
            "....AMMAAMMA....",
            ".....AA..AA.....",
        ],
        "idle_3": [  # Neutral relaxed (arms tucked slightly closer)
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBBBBBBA...",
            "...ACDDDDDDCA...",
            "...ADDDDDDDDA...",
            "...ADEDDDDEDA...",
            "...ADDDDDDDDA...",
            "....AFFFFFFA....",
            "...AAGGHHGGAA...",
            "...AGHHHHHHGA...",
            "..ADAHHHHHHADA..",
            "...AAHHHHHHAA...",
            "....AIIJJIIA....",
            "....AHHHHHHA....",
            "....AKKKKKKA....",
            "....AKKAAKKA....",
            "....ALKAALKA....",
            "....AMMAAMMA....",
            "....AMMAAMMA....",
            ".....AA..AA.....",
        ],

        # --- Row 1: walk (4-step cycle, planted foot cleanly at y=19) ---
        "walk_0": [  # Left leg forward/planted (y=19), right leg lifted/back (y=18), right arm forward
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBBBBBBA...",
            "...ACDDDDDDCA...",
            "...ADDDDDDDDA...",
            "...ADEDDDDEDA...",
            "...ADDDDDDDDA...",
            "....AFFFFFFA....",
            "...AAGGHHGGAA...",
            "..AGHHHHHHHGA...",  # viewer-left arm swung higher/out
            "...AAHHHHHHADA..",  # viewer-right arm swinging down/forward
            "...AAHHHHHHAA...",
            "....AIIJJIIA....",
            "....AHHHHHHA....",
            "....AKKKKKKA....",
            "....AKKAAKKA....",
            "...AKKAAALLKA...",  # left leg steps forward, right leg shadows back
            "...AMMA..AMMA...",
            "...AMMA...AA....",  # right boot lifted at y=18!
            "....AA..........",  # left foot planted cleanly at y=19!
        ],
        "walk_1": [  # Passing neutral (right arm slightly forward, both hands visible, planted y=19)
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBBBBBBA...",
            "...ACDDDDDDCA...",
            "...ADDDDDDDDA...",
            "...ADEDDDDEDA...",
            "...ADDDDDDDDA...",
            "....AFFFFFFA....",
            "...AAGGHHGGAA...",
            "..AGHHHHHHHHGA..",
            "..ADAHHHHHHADA..",
            "...AAHHHHHHAA...",
            "....AIIJJIIA....",
            "....AHHHHHHA....",
            "....AKKKKKKA....",
            "....AKKAAKKA....",
            "....AKLAALKA....",
            "....AMMAAMMA....",
            "....AMMA.MMA....",
            ".....AA..AA.....",
        ],
        "walk_2": [  # Mirror of walk_0: Right leg forward/planted (y=19), left leg lifted (y=18)
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBBBBBBA...",
            "...ACDDDDDDCA...",
            "...ADDDDDDDDA...",
            "...ADEDDDDEDA...",
            "...ADDDDDDDDA...",
            "....AFFFFFFA....",
            "...AAGGHHGGAA...",
            "...AGHHHHHHHGA..",  # viewer-right arm swung higher/out
            "..ADAHHHHHHAA...",  # viewer-left arm swinging down/forward
            "...AAHHHHHHAA...",
            "....AIIJJIIA....",
            "....AHHHHHHA....",
            "....AKKKKKKA....",
            "....AKKAAKKA....",
            "...AKLLAAAKKA...",  # right leg forward, left leg shadows back
            "...AMMA..AMMA...",
            "....AA...AMMA...",  # left boot lifted at y=18!
            "..........AA....",  # right foot planted cleanly at y=19!
        ],
        "walk_3": [  # Passing neutral (left arm slightly forward, gentle 1px bob, both hands visible)
            "................",
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBBBBBBA...",
            "...ACDDDDDDCA...",
            "...ADDDDDDDDA...",
            "...ADEDDDDEDA...",
            "...ADDDDDDDDA...",
            "....AFFFFFFA....",
            "...AAGGHHGGAA...",
            "..AGHHHHHHHHGA..",
            "..ADAHHHHHHADA..",
            "...AAIIJJIIAA...",
            "....AHHHHHHA....",
            "....AKKKKKKA....",
            "....AKKAAKKA....",
            "....ALKAALKA....",
            "....AMMAAMMA....",
            "....AMMAAMMA....",
            ".....AA..AA.....",
        ],

        # --- Row 2: work (hammer/hoe mining-farming action, strictly exact palette) ---
        "work_0": [  # Wind-up: leaning slightly left, wooden hammer/hoe angled at right
            "....AAAAAA......",
            "...ABBBBBBA.....",
            "..ABBBBBBBBA....",
            "..ACDDDDDDCA....",
            "..ADDDDDDDDA..A.",
            "..ADEDDDDEDA.AKA",  # hammer head
            "..ADDDDDDDDA.ALA",
            "...AFFFFFFA..ABA",  # wooden shaft
            "..AAGGHHGGAA.AA.",
            ".AGHHHHHHHHGA...",
            ".ADAHHHHHHADBA..",  # right hand grips shaft
            "..AAHHHHHHABAA..",
            "...AIIJJIIBA....",
            "...AHHHHHHA.....",
            "...AKKKKKKA.....",
            "...AKKAAKKA.....",
            "..ALKA..AKLA....",
            "..AMMA..AMMA....",
            "..AMMA..AMMA....",
            "...AA....AA.....",
        ],
        "work_1": [  # Raise overhead: tool hoisted high above right shoulder
            "....AAAAAA...AA.",
            "...ABBBBBBA.AKKA",  # raised hammer/hoe head high!
            "..ABBBBBBBBAALLA",
            "..ACDDDDDDCAABAA",
            "..ADDDDDDDDABA..",
            "..ADEDDDDEDA.B..",
            "..ADDDDDDDDA.A..",
            "...AFFFFFFAAD...",  # raised hand gripping handle
            "..AAGGHHGGAGA...",
            ".AGHHHHHHHHAA...",
            ".ADAHHHHHHAA....",
            "..AAHHHHHHAA....",
            "...AIIJJIIAA....",
            "...AHHHHHHA.....",
            "...AKKKKKKA.....",
            "...AKKAAKKA.....",
            "..ALKA..AKLA....",
            "..AMMA..AMMA....",
            "..AMMA..AMMA....",
            "...AA....AA.....",
        ],
        "work_2": [  # Strike down! Shifted 1px left to match work_0/1/3; entire hammer head inside x<=14
            "................",
            "....AAAAAA......",
            "...ABBBBBBA.....",
            "..ABBBBBBBBA....",
            "..ACDDDDDDCA....",
            "..ADDDDDDDDA....",
            "..ADEDDDDEDA....",
            "..ADDDDDDDDA....",
            "...AFFFFFFA.....",
            "..AAGGHHGGAA....",
            ".AGHHHHHHHHGA...",
            ".ADAHHHHHHADA...",
            "..AAHHHHHHABAA..",  # arm swings shaft down-right
            "...AIIJJIIA.BA..",
            "...AHHHHHHAABA..",
            "...AKKKKKKAAKKA.",  # crisp 2x2 hammer head inside x<=14
            "...AKKAAKKAALLA.",  # dark hammer block, right outline at x=14
            "..AMMA..AMMAJJA.",  # crisp gold sparks J at impact
            "..AMMA..AMMA.DA.",  # lingering dust puff D
            "...AA....AA..AA.",
        ],
        "work_3": [  # Recover: lifting tool back up, tiny lingering dust mote
            "....AAAAAA......",
            "...ABBBBBBA.....",
            "..ABBBBBBBBA....",
            "..ACDDDDDDCA....",
            "..ADDDDDDDDA....",
            "..ADEDDDDEDA....",
            "..ADDDDDDDDA....",
            "...AFFFFFFA.....",
            "..AAGGHHGGAA....",
            ".AGHHHHHHHHGA...",
            ".ADAHHHHHHADAA..",
            "..AAHHHHHHABKLA.",  # hammer held lower-right recovering
            "...AIIJJIIABAJA.",  # faint spark
            "...AHHHHHHAA.AA.",
            "...AKKKKKKA.....",
            "...AKKAAKKA..D..",  # floating dust puff
            "..ALKA..AKLA....",
            "..AMMA..AMMA....",
            "..AMMA..AMMA....",
            "...AA....AA.....",
        ],

        # --- Row 3: pray (clasped bow -> rising -> skyward faith sparkle -> joyful hop) ---
        "pray_0": [  # Hands clasped in front of chest, head gently bowed, eyes closed
            "................",
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBBBBBBA...",
            "...ACDDDDDDCA...",
            "...ADDDDDDDDA...",
            "...ADADDDDADA...",  # serene closed eyes
            "...ADDDDDDDDA...",
            "....AFFFFFFA....",
            "...AAGGHHGGAA...",
            "...AGHADDAHGA...",  # symmetric skin-colored clasp framed by blue sleeves
            "...AAHHAAHHAA...",  # clean 2px outline under clasped hands, tunic continuous
            "....AIIJJIIA....",
            "....AHHHHHHA....",
            "....AKKKKKKA....",
            "....AKKAAKKA....",
            "....ALKAALKA....",
            "....AMMAAMMA....",
            "....AMMAAMMA....",
            ".....AA..AA.....",
        ],
        "pray_1": [  # Arms rising outward, head lifts upright looking skyward, first faith spark
            ".....AAAAAA..J..",
            "....ABBBBBBA....",
            "...ABBBBBBBBA...",
            "...ACDDDDDDCA...",
            "...ADEDDDDEDA...",  # eyes looking slightly upward
            "...ADDDDDDDDA...",
            "...ADDDDDDDDA...",
            "....AFFFFFFA....",
            ".AAAGGHHGGAAA...",
            ".ADAGHHHHGADA...",  # arms raising outward!
            "..AAHHHHHHAA....",
            "...AAHHHHAA.....",
            "....AIIJJIIA....",
            "....AHHHHHHA....",
            "....AKKKKKKA....",
            "....AKKAAKKA....",
            "....ALKAALKA....",
            "....AMMAAMMA....",
            "....AMMAAMMA....",
            ".....AA..AA.....",
        ],
        "pray_2": [  # Arms raised high skyward w/ golden faith sparkles!
            "..J..AAAAAA..J..",  # golden faith sparkles above!
            ".J.J.ABBBBA.J.J.",
            "....ABBBBBBA....",
            "...ABBBBBBBBA...",
            "...ACDDDDDDCA...",
            ".A.ADDDDDDDDA.A.",
            "ADA.ADEDDDDEDA.A",  # wait let's keep 16 chars clean
            "AGA.AFFFFFFA.AGA",
            ".AGGHHGGHHGGGA..",
            "..AAHHHHHHAA....",
            "...AAHHHHAA.....",
            "....AHHHHHA.....",
            "....AIIJJIIA....",
            "....AHHHHHHA....",
            "....AKKKKKKA....",
            "....AKKAAKKA....",
            "....ALKAALKA....",
            "....AMMAAMMA....",
            "....AMMAAMMA....",
            ".....AA..AA.....",
        ],
        "pray_3": [  # Joyful hop celebrate! (lifted 1px off ground, legs wide, arms high, sparkles)
            "...J.AAAAAA.J...",
            "..J.ABBBBBBA.J..",
            "...ABBBBBBBBA...",
            "...ACDDDDDDCA...",
            ".AAADEDDDDEDA.AA",
            "ADAAADDDDDDDAAAD",
            ".AGAAFFFFFFAAGA.",
            "..AGHHHHHHHHGA..",
            "...AAHHHHHHAA...",
            "....AHHHHHHA....",
            "....AIIJJIIA....",
            "....AHHHHHHA....",
            "....AKKKKKKA....",
            "...AKKAAAAKKA...",
            "...ALKA..AKLA...",
            "...AMMA..AMMA...",
            "...AMMA..AMMA...",
            "....AA....AA....",  # hopped 2px off ground!
            "................",
            "................",
        ],
    }

    # Fix pray_2 carefully for crisp symmetric raised arms (exact 16 chars, cute face!)
    frames_rows["pray_2"] = [
        "..J..AAAAAA..J..",
        "....ABBBBBBA..J.",
        ".J.ABBBBBBBBA...",
        "...ACDDDDDDCA...",
        ".AAADDDDDDDDAAA.",
        "ADAAADEDDDDEDAAD",
        "AGAAADDDDDDDAAAD",
        ".AGAAFFFFFFAAGA.",
        "..AGHHHHHHHHGA..",
        "...AAHHHHHHAA...",
        "....AHHHHHHA....",
        "....AHHHHHHA....",
        "....AIIJJIIA....",
        "....AHHHHHHA....",
        "....AKKKKKKA....",
        "....AKKAAKKA....",
        "....ALKAALKA....",
        "....AMMAAMMA....",
        "....AMMAAMMA....",
        ".....AA..AA.....",
    ]
    # Clean outline on raised hands in pray_2 (no weird stray D on border)
    frames_rows["pray_2"] = [
        "..J..AAAAAA..J..",
        ".J..ABBBBBBA....",
        "...ABBBBBBBBA.J.",
        "...ACDDDDDDCA...",
        ".AAADDDDDDDDAAA.",
        "AD.ADEDDDDEDA.DA",
        "AG.ADDDDDDDDA.GA",
        ".AGAAFFFFFFAAGA.",
        "..AGHHHHHHHHGA..",
        "...AAHHHHHHAA...",
        "....AHHHHHHA....",
        "....AHHHHHHA....",
        "....AIIJJIIA....",
        "....AHHHHHHA....",
        "....AKKKKKKA....",
        "....AKKAAKKA....",
        "....ALKAALKA....",
        "....AMMAAMMA....",
        "....AMMAAMMA....",
        ".....AA..AA.....",
    ]
    # Wait x=0..15: ensure outer border of hands is A (closed dark outline)
    frames_rows["pray_2"] = [
        "..J..AAAAAA..J..",
        ".J..ABBBBBBA....",
        "...ABBBBBBBBA.J.",
        ".AA.ACDDDDCCA.AA",
        "ADA.ADDDDDDDA.DA",  # wait len=16: A(0)D(1)A(2).(3)A(4)D(5..11)A(12).(13)D(14)A(15) - cute raised arms!
        "AGA.ADEDDDDEDA.A",
        ".AG.ADDDDDDDA.GA",
        "..AA.AFFFFFFA.AA",
        "...AGHHHHHHHHGA.",
        "...AAHHHHHHAA...",
        "....AHHHHHHA....",
        "....AHHHHHHA....",
        "....AIIJJIIA....",
        "....AHHHHHHA....",
        "....AKKKKKKA....",
        "....AKKAAKKA....",
        "....ALKAALKA....",
        "....AMMAAMMA....",
        "....AMMAAMMA....",
        ".....AA..AA.....",
    ]
    # Even cleaner symmetric raised-arms pray_2 (head width strictly 10px, hands nicely outlined!):
    frames_rows["pray_2"] = [
        "..J..AAAAAA..J..",
        ".J..ABBBBBBA..J.",
        "...ABBBBBBBBA...",
        "...ACDDDDDDCA...",
        ".AA.ADDDDDDA.AA.",
        "ADAAADEDDDEDAAAD",  # Wait D at 15 touches edge without outline
        "AGAAADDDDDDDAAAG",
        ".AGAAFFFFFFAAGA.",
        "..AGHHHHHHHHGA..",
        "...AAHHHHHHAA...",
        "....AHHHHHHA....",
        "....AHHHHHHA....",
        "....AIIJJIIA....",
        "....AHHHHHHA....",
        "....AKKKKKKA....",
        "....AKKAAKKA....",
        "....ALKAALKA....",
        "....AMMAAMMA....",
        "....AMMAAMMA....",
        ".....AA..AA.....",
    ]
    # Actually let's narrow raised arms to 1px inward so both sides have clean dark outline A!
    frames_rows["pray_2"] = [
        "..J..AAAAAA..J..",
        ".J..ABBBBBBA..J.",
        "...ABBBBBBBBA...",
        ".A.ACDDDDDDCA.A.",
        "ADAADDDDDDDDAADA",
        "AGAADEDDDDEDAAGA",
        ".AGADDDDDDDDAGA.",
        ".AG.AFFFFFFA.GA.",
        "..AGHHHHHHHHGA..",
        "...AAHHHHHHAA...",
        "....AHHHHHHA....",
        "....AHHHHHHA....",
        "....AIIJJIIA....",
        "....AHHHHHHA....",
        "....AKKKKKKA....",
        "....AKKAAKKA....",
        "....ALKAALKA....",
        "....AMMAAMMA....",
        "....AMMAAMMA....",
        ".....AA..AA.....",
    ]
    # Fix pray_1 and pray_3 symmetry with exact outline A on hands too:
    frames_rows["pray_1"] = [
        ".....AAAAAA..J..",
        "....ABBBBBBA....",
        "...ABBBBBBBBA...",
        "...ACDDDDDDCA...",
        "...ADEDDDDEDA...",
        "...ADDDDDDDDA...",
        "...ADDDDDDDDA...",
        ".A..AFFFFFFA..A.",
        "ADAAGGHHGGAAADA.",
        ".AGAHHHHHHHAGA..",
        "..AAHHHHHHAA....",
        "...AAHHHHAA.....",
        "....AIIJJIIA....",
        "....AHHHHHHA....",
        "....AKKKKKKA....",
        "....AKKAAKKA....",
        "....ALKAALKA....",
        "....AMMAAMMA....",
        "....AMMAAMMA....",
        ".....AA..AA.....",
    ]
    frames_rows["pray_1"][8] = "ADAAGGHHGGAADAA."
    # Check exact symmetry for pray_1 (both forearms connected cleanly into blue sleeves):
    frames_rows["pray_1"] = [
        ".....AAAAAA..J..",
        "....ABBBBBBA....",
        "...ABBBBBBBBA...",
        "...ACDDDDDDCA...",
        "...ADEDDDDEDA...",
        "...ADDDDDDDDA...",
        "...ADDDDDDDDA...",
        "AAA.AFFFFFFA.AAA",
        "ADAAGGHHHHGGAADA",
        "AGGGHHHHHHHHGGGA",
        ".AAAHHHHHHHHAAA.",
        "...AAHHHHHHAA...",
        "....AIIJJIIA....",
        "....AHHHHHHA....",
        "....AKKKKKKA....",
        "....AKKAAKKA....",
        "....ALKAALKA....",
        "....AMMAAMMA....",
        "....AMMAAMMA....",
        ".....AA..AA.....",
    ]
    frames_rows["pray_3"] = [
        ".J...AAAAAA...J.",
        "..J.ABBBBBBA.J..",
        ".A.ABBBBBBBBA.A.",
        "ADAACDDDDDDCAADA",
        "AGAADEDDDDEDAAGA",
        ".AGADDDDDDDDAGA.",
        ".AGA.FFFFFF.AGA.",
        "..AGHHHHHHHHGA..",
        "...AAHHHHHHAA...",
        "....AHHHHHHA....",
        "....AIIJJIIA....",
        "....AHHHHHHA....",
        "....AKKKKKKA....",
        "...AKKAAAAKKA...",
        "...ALKA..AKLA...",
        "...AMMA..AMMA...",
        "...AMMA..AMMA...",
        "....AA....AA....",
        "................",
        "................",
    ]
    # Also ensure walk_0 and walk_2 are exact clean mirrors and well-outlined!
    frames_rows["walk_0"] = [
        ".....AAAAAA.....",
        "....ABBBBBBA....",
        "...ABBBBBBBBA...",
        "...ACDDDDDDCA...",
        "...ADDDDDDDDA...",
        "...ADEDDDDEDA...",
        "...ADDDDDDDDA...",
        "....AFFFFFFA....",
        "...AAGGHHGGAA...",
        "..AGHHHHHHHGA...",
        ".ADAAHHHHHHAA...",
        "..AAAHHHHHHADA..",
        "....AIIJJIIAA...",
        "....AHHHHHHA....",
        "....AKKKKKKA....",
        "....AKKAAKKA....",
        "...AKKAAALLKA...",
        "...AMMA..AMMA...",
        "...AMMA...AA....",
        "....AA..........",
    ]
    # True horizontal mirror of walk_0 for walk_2 (except eyes/hair stay centered cleanly)
    frames_rows["walk_2"] = [r[::-1] for r in frames_rows["walk_0"]]
    # Restore walk_0/walk_2 arm outline polish
    frames_rows["walk_0"][9] = "..AGHHHHHHHGA..."
    frames_rows["walk_0"][10] = ".ADAAHHHHHHGAA.."
    frames_rows["walk_0"][11] = "..AAAHHHHHHADA.."
    frames_rows["walk_0"][12] = "....AIIJJIIAA..."
    frames_rows["walk_0"][16] = "...AKKAAALKA...."
    frames_rows["walk_0"][17] = "...AMMA.AMMA...."
    frames_rows["walk_0"][18] = "...AMMA..AA....."
    frames_rows["walk_0"][19] = "....AA.........."
    frames_rows["walk_2"] = [r[::-1] for r in frames_rows["walk_0"]]

    ordered_names = [
        "idle_0", "idle_1", "idle_2", "idle_3",
        "walk_0", "walk_1", "walk_2", "walk_3",
        "work_0", "work_1", "work_2", "work_3",
        "pray_0", "pray_1", "pray_2", "pray_3",
    ]
    for name in ordered_names:
        frames_rows[name] = assert_grid(frames_rows[name], 16, 20, palette, f"male.{name}")

    return {
        "schema": "codeart2d.pixelspec.v1",
        "name": "villager_male",
        "canvas": [16, 20],
        "anchor_px": [8, 20],
        "palette": palette,
        "outline": {"mode": "none"},
        "poses": frames_rows,
        "layers": [{"name": "body", "z": 0, "origin": [0, 0], "rows": "idle_0"}],
        "frames": [{"name": n, "layers": {"body": {"rows": n}}} for n in ordered_names],
        "clips": {
            "idle": {"frames": ["idle_0", "idle_1", "idle_2", "idle_3"], "duration_ms": [320, 320, 140, 300], "loop": True},
            "walk": {"frames": ["walk_0", "walk_1", "walk_2", "walk_3"], "duration_ms": 150, "loop": True},
            "work": {"frames": ["work_0", "work_1", "work_2", "work_3"], "duration_ms": [200, 180, 140, 220], "loop": True},
            "pray": {"frames": ["pray_0", "pray_1", "pray_2", "pray_3"], "duration_ms": [280, 200, 240, 220], "loop": True},
        },
    }


def build_villager_female_spec(palettes_data: dict) -> dict:
    """16x20 female villager using strictly the exact 14-color palette & Frame 0 from palettes.json."""
    info = palettes_data["exact_sprites"]["villager_female"]["logical_grid"]
    palette = info["legend"]
    base = info["rows"]

    # Legend reminder:
    # A #221816 outline   B #b05e2e hair      C #f2cc56 gold/ribbon
    # D #803e1e hair_dk   E #f6cea8 skin      F #201a1e eye
    # G #f49a92 blush     H #dba67e skin_sh   I #cc584e dress_red
    # J #f4e8ce apron     K #623e24 belt      L #9c3a34 dress_dk
    # M #d4c4a8 apron_sh  N #4c3020 boots

    frames_rows: dict[str, list[str]] = {
        # --- Row 0: idle ---
        "idle_0": list(base),  # EXACT match to original villager_female.png
        "idle_1": [  # Breath bob 1px down (skirt compresses cleanly, feet planted y=19)
            "................",
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBCCBBBA...",
            "..ABDEEEEEEDBA..",
            "..ABBEEEEEEBBA..",
            "..ABDEFEEFEDBA..",
            "..ABBEGEEGEBBA..",
            "...AAHHHHHHAA...",
            "...AAIIJJIIAA...",
            "..AAIIIJJIIIAA..",
            "..AEAIIJJIIAEA..",
            "...AAKKCCKKAA...",
            "...AIIJJJJIIA...",
            "..AAILJJJJLIAA..",
            "..AILLMMMMLLIA..",
            "...AAAAAAAAAA...",
            "....ANNAANNA....",
            "....ANNAANNA....",
            ".....AA..AA.....",
        ],
        "idle_2": [  # Cute blink (eyes closed, rosy blush kept!)
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBCCBBBA...",
            "..ABDEEEEEEDBA..",
            "..ABBEEEEEEBBA..",
            "..ABDEAEEAEDBA..",  # eyes closed!
            "..ABBEGEEGEBBA..",
            "...AAHHHHHHAA...",
            "...AAIIJJIIAA...",
            "..AAIIIJJIIIAA..",
            "..AEAIIJJIIAEA..",
            "...AAKKCCKKAA...",
            "...AIIJJJJIIA...",
            "...AIIJJJJIIA...",
            "..AAILJJJJLIAA..",
            "..AILLMMMMLLIA..",
            "...AAAAAAAAAA...",
            "....ANNAANNA....",
            "....ANNAANNA....",
            ".....AA..AA.....",
        ],
        "idle_3": [  # Relaxed gentle settle (skirt flares slightly calmer)
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBCCBBBA...",
            "..ABDEEEEEEDBA..",
            "..ABBEEEEEEBBA..",
            "..ABDEFEEFEDBA..",
            "..ABBEGEEGEBBA..",
            "...AAHHHHHHAA...",
            "...AAIIJJIIAA...",
            "...AAIIJJIIAA...",
            "..AEAIIJJIIAEA..",
            "...AAKKCCKKAA...",
            "...AIIJJJJIIA...",
            "...AIIJJJJIIA...",
            "..AAILJJJJLIAA..",
            "..AILLMMMMLLIA..",
            "...AAAAAAAAAA...",
            "....ANNAANNA....",
            "....ANNAANNA....",
            ".....AA..AA.....",
        ],

        # --- Row 1: walk (4-step cycle, swaying skirt/apron, planted foot at y=19) ---
        "walk_0": [  # Left foot planted at y=19, right foot lifted at y=18, skirt sways right!
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBCCBBBA...",
            "..ABDEEEEEEDBA..",
            "..ABBEEEEEEBBA..",
            "..ABDEFEEFEDBA..",
            "..ABBEGEEGEBBA..",
            "...AAHHHHHHAA...",
            "...AAIIJJIIAA...",
            "..AAIIIJJIIAA...",
            ".AEAIIIJJIIAAA..",  # viewer-left arm up slightly
            "..AAAKKCCKKAEA..",  # viewer-right arm down/forward
            "...AIIJJJJIIAA..",
            "...AIIJJJJIIA...",
            "...AILJJJJLIAA..",
            "..AILLMMMMLLIA..",
            "...AAAAAAAAAA...",
            "...ANNA..ANNA...",
            "...ANNA...AA....",  # right boot lifted at y=18!
            "....AA..........",  # left boot planted cleanly at y=19!
        ],
        "walk_1": [  # Passing neutral (both hands visible, slight right step bounce, planted y=19)
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBCCBBBA...",
            "..ABDEEEEEEDBA..",
            "..ABBEEEEEEBBA..",
            "..ABDEFEEFEDBA..",
            "..ABBEGEEGEBBA..",
            "...AAHHHHHHAA...",
            "...AAIIJJIIAA...",
            "..AAIIIJJIIIAA..",
            "..AEAIIJJIIAEA..",
            "...AAKKCCKKAA...",
            "...AIIJJJJIIA...",
            "...AIIJJJJIIA...",
            "..AAILJJJJLIAA..",
            "..AILLMMMMLLIA..",
            "...AAAAAAAAAA...",
            "....ANNAANNA....",
            "....ANNA.NNA....",
            ".....AA..AA.....",
        ],
        "walk_2": [],  # Filled as exact mirror of walk_0 below!
        "walk_3": [  # Passing neutral (both hands visible, gentle 1px bob, planted y=19)
            "................",
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBCCBBBA...",
            "..ABDEEEEEEDBA..",
            "..ABBEEEEEEBBA..",
            "..ABDEFEEFEDBA..",
            "..ABBEGEEGEBBA..",
            "...AAHHHHHHAA...",
            "..AAIIIJJIIIAA..",
            "..AEAIIJJIIAEA..",
            "...AAKKCCKKAA...",
            "...AIIJJJJIIA...",
            "...AIIJJJJIIA...",
            "..AAILJJJJLIAA..",
            "..AILLMMMMLLIA..",
            "...AAAAAAAAAA...",
            "....ANNAANNA....",
            "....ANNAANNA....",
            ".....AA..AA.....",
        ],

        # --- Row 2: work (wooden farming hoe / rake swing, strictly exact 14-color palette) ---
        "work_0": [  # Wind-up: hoe held diagonally at viewer-right
            "....AAAAAA......",
            "...ABBBBBBA.....",
            "..ABBBCCBBBA....",
            ".ABDEEEEEEDBA...",
            ".ABBEEEEEEBBA...",
            ".ABDEFEEFEDBA.A.",
            ".ABBEGEEGEBBAAMA",  # light metal/stone hoe head (apron-tan M)
            "..AAHHHHHHAA.AKA",  # dark wood collar
            "..AAIIJJIIAA.ABA",
            ".AAIIIJJIIIAA.A.",
            ".AEAIIJJIIAEAA..",
            "..AAKKCCKKAKAA..",  # hand gripping handle
            "..AIIJJJJIKAA...",
            "..AIIJJJJIIA....",
            ".AAILJJJJLIAA...",
            ".AILLMMMMLLIA...",
            "..AAAAAAAAAA....",
            "...ANNA.ANNA....",
            "...ANNA.ANNA....",
            "....AA...AA.....",
        ],
        "work_1": [  # Raise overhead: hoe hoisted high above shoulder!
            "....AAAAAA...AA.",
            "...ABBBBBBA.AMMA",  # hoe head raised high!
            "..ABBBCCBBBAAMKA",
            ".ABDEEEEEEDBA.A.",
            ".ABBEEEEEEBBA.K.",
            ".ABDEFEEFEDBA.A.",
            ".ABBEGEEGEBBAE..",  # hand reaching up!
            "..AAHHHHHHAAIA..",
            "..AAIIJJIIAAA...",
            ".AAIIIJJIIAA....",
            ".AEAIIJJIIA.....",
            "..AAKKCCKKA.....",
            "..AIIJJJJIA.....",
            "..AIIJJJJIA.....",
            ".AAILJJJJLIA....",
            ".AILLMMMMLLIA...",
            "..AAAAAAAAAA....",
            "...ANNA.ANNA....",
            "...ANNA.ANNA....",
            "....AA...AA.....",
        ],
        "work_2": [  # Strike down! Shifted 1px left to match work_0/1/3; entire hoe blade inside x<=14
            "................",
            "....AAAAAA......",
            "...ABBBBBBA.....",
            "..ABBBCCBBBA....",
            ".ABDEEEEEEDBA...",
            ".ABBEEEEEEBBA...",
            ".ABDEFEEFEDBA...",
            ".ABBEGEEGEBBA...",
            "..AAHHHHHHAA....",
            "..AAIIJJIIAA....",
            ".AAIIIJJIIIAA...",
            ".AEAIIJJIIAEA...",
            "..AAKKCCKKAKA...",
            "..AIIJJJJIIAKA..",
            ".AAILJJJJLIAAKA.",
            ".AILLMMMMLLAMMA.",  # hoe blade strikes earth inside x<=14
            "..AAAAAAAAAAAMA.",  # tapered blade tip, right outline at x=14
            "..ANNA.ANNA.CJA.",  # bright gold spark C + dust J
            "..ANNA.ANNA..CA.",  # lingering spark inside x<=14
            "...AA...AA...AA.",
        ],
        "work_3": [  # Recover: lifting hoe back up, faint soil dust puff
            "....AAAAAA......",
            "...ABBBBBBA.....",
            "..ABBBCCBBBA....",
            ".ABDEEEEEEDBA...",
            ".ABBEEEEEEBBA...",
            ".ABDEFEEFEDBA...",
            ".ABBEGEEGEBBA...",
            "..AAHHHHHHAA....",
            "..AAIIJJIIAA....",
            ".AAIIIJJIIIAA...",
            ".AEAIIJJIIAEAA..",
            "..AAKKCCKKAKMMA.",  # hoe recovering low-right
            "..AIIJJJJIA.KCA.",  # tiny lingering spark
            "..AIIJJJJIA..AA.",
            ".AAILJJJJLIA....",
            ".AILLMMMMLLIA.J.",  # dust mote rising
            "..AAAAAAAAAA....",
            "...ANNA.ANNA....",
            "...ANNA.ANNA....",
            "....AA...AA.....",
        ],

        # --- Row 3: pray (clasped hands bow -> rising -> skyward faith sparkles -> joyful hop) ---
        "pray_0": [  # Hands clasped over heart/apron, head gently bowed, serene closed eyes
            "................",
            ".....AAAAAA.....",
            "....ABBBBBBA....",
            "...ABBBCCBBBA...",
            "..ABDEEEEEEDBA..",
            "..ABBEEEEEEBBA..",
            "..ABDEAEEAEDBA..",  # eyes serenely closed
            "..ABBEGEEGEBBA..",
            "...AAHHHHHHAA...",
            "...AAIIJJIIAA...",
            "...AAIHEEHIAA...",  # hands E clasped gently at chest!
            "...AAIAAAAIAA...",  # crisp dark cuff under hands
            "...AAKKCCKKAA...",
            "...AIIJJJJIIA...",
            "..AAILJJJJLIAA..",
            "..AILLMMMMLLIA..",
            "...AAAAAAAAAA...",
            "....ANNAANNA....",
            "....ANNAANNA....",
            ".....AA..AA.....",
        ],
        "pray_1": [  # Arms rising outward, smiling skyward, symmetric bodice/apron, faith spark!
            ".....AAAAAA..C..",
            "....ABBBBBBA....",
            "...ABBBCCBBBA...",
            "..ABDEEEEEEDBA..",
            "..ABDEFEEFEDBA..",
            "..ABBEEEEEEBBA..",
            "..ABBEGEEGEBBA..",
            "AAA.AHHHHHHA.AAA",
            "AEA.AIIJJIIA.AEA",
            "AIAAIIIJJIIIAAIA",
            ".AAAAIIJJIIAAAA.",
            "...AAKKCCKKAA...",
            "...AIIJJJJIIA...",
            "...AIIJJJJIIA...",
            "..AAILJJJJLIAA..",
            "..AILLMMMMLLIA..",
            "...AAAAAAAAAA...",
            "....ANNAANNA....",
            "....ANNAANNA....",
            ".....AA..AA.....",
        ],
        "pray_2": [  # Arms raised high skyward w/ golden faith sparkles!
            "..C..AAAAAA..C..",
            ".C..ABBBBBBA..C.",
            "...ABBBCCBBBA...",
            ".A.ABDEEEEDBA.A.",
            "AEAABBEEEEBBAEA.",
            "AIAABEFEEFEBAIA.",
            ".AIABEGEEGEBAIA.",
            ".AI.AHHHHHHA.IA.",
            "..AAIIIJJIIIAA..",
            "...AAIIJJIIAA...",
            "...AAKKCCKKAA...",
            "...AIIJJJJIIA...",
            "...AIIJJJJIIA...",
            "..AAILJJJJLIAA..",
            "..AILLMMMMLLIA..",
            "...AAAAAAAAAA...",
            "....ANNAANNA....",
            "....ANNAANNA....",
            ".....AA..AA.....",
            "................",
        ],
        "pray_3": [  # Joyful hop celebrate! (lifted 2px off ground, flared skirt, twinkling sparkles)
            ".C...AAAAAA...C.",
            "..C.ABBBBBBA.C..",
            ".A.ABBBCCBBBA.A.",
            "AEAABDEEEEDBAEA.",
            "AIAABEFEEFEBAIA.",
            ".AIABEGEEGEBAIA.",
            "..AAAHHHHHHAAA..",
            "...AAIIJJIIAA...",
            "...AAKKCCKKAA...",
            "...AIIJJJJIIA...",
            "..AAILJJJJLIAA..",
            ".AILLMMMMMMLLIA.",
            ".AAAAAAAAAAAAAA.",
            "..ANNA....ANNA..",
            "..ANNA....ANNA..",
            "...AA......AA...",
            "................",
            "................",
            "................",
            "................",
        ],
    }

    # Exact symmetry polish for female walk_2, pray_2, pray_3
    frames_rows["walk_2"] = [r[::-1] for r in frames_rows["walk_0"]]

    frames_rows["pray_2"] = [
        "..C..AAAAAA..C..",
        ".C..ABBBBBBA..C.",
        "...ABBBCCBBBA...",
        ".A.ABDEEEEDBA.A.",
        "AEAABEEEEEEBAEA.",
        "AIAABEFEEFEBAIA.",
        ".AIABEGEEGEBAIA.",
        ".AI.AHHHHHHA.IA.",
        "..AAIIIJJIIIAA..",
        "...AAIIJJIIAA...",
        "...AAIIJJIIAA...",
        "...AAKKCCKKAA...",
        "...AIIJJJJIIA...",
        "...AIIJJJJIIA...",
        "..AAILJJJJLIAA..",
        "..AILLMMMMLLIA..",
        "...AAAAAAAAAA...",
        "....ANNAANNA....",
        "....ANNAANNA....",
        ".....AA..AA.....",
    ]
    # Keep pray_2 female hair width & hands cleanly outlined (16 chars exact)
    frames_rows["pray_2"] = [
        "..C..AAAAAA..C..",
        ".C..ABBBBBBA..C.",
        "...ABBBCCBBBA...",
        ".A.BDEEEEEEDB.A.",
        "AEABBEEEEEEBBAEA",
        "AIABDEFEEFEDBAIA",
        ".AIABEGEEGEBAIA.",
        "..AAAHHHHHHAAA..",
        "..AAIIIJJIIIAA..",
        "...AAIIJJIIAA...",
        "...AAIIJJIIAA...",
        "...AAKKCCKKAA...",
        "...AIIJJJJIIA...",
        "...AIIJJJJIIA...",
        "..AAILJJJJLIAA..",
        "..AILLMMMMLLIA..",
        "...AAAAAAAAAA...",
        "....ANNAANNA....",
        "....ANNAANNA....",
        ".....AA..AA.....",
    ]
    # Restore outer dark outline around hair on y=3, and raised sleeves on y=4,5:
    frames_rows["pray_2"] = [
        "..C..AAAAAA..C..",
        ".C..ABBBBBBA..C.",
        "...ABBBCCBBBA...",
        ".A.ABDEEEEDBA.A.",
        "AEAABEEEEEEBAAEA",
        "AIAABEFEEFEBAAIA",
        ".AIABEGEEGEBAIA.",
        "..AAAHHHHHHAAA..",
        "..AAIIIJJIIIAA..",
        "...AAIIJJIIAA...",
        "...AAIIJJIIAA...",
        "...AAKKCCKKAA...",
        "...AIIJJJJIIA...",
        "...AIIJJJJIIA...",
        "..AAILJJJJLIAA..",
        "..AILLMMMMLLIA..",
        "...AAAAAAAAAA...",
        "....ANNAANNA....",
        "....ANNAANNA....",
        ".....AA..AA.....",
    ]
    # Actually simplest exact 16-char symmetric female raised arms with outer outline A:
    frames_rows["pray_2"] = [
        "..C..AAAAAA..C..",
        ".C..ABBBBBBA..C.",
        "...ABBBCCBBBA...",
        ".A..BDDDDDDB..A.",  # nope use E skin!
    ]
    # Let's build female pray_2 and pray_3 cleanly with 1-char-exact columns (cols 0..15):
    frames_rows["pray_2"] = [
        #0123456789012345
        "..C..AAAAAA..C..",
        ".C..ABBBBBBA..C.",
        "...ABBBCCBBBA...",
        ".A.ABDEEEEDBA.A.",
        "AEAABEEEEEEBAEA.",  # 16: len check!
        "AIAABEFEEFEBAIA.",
        ".AIABEGEEGEBAIA.",
        "..AAAHHHHHHAAA..",
        "..AAIIIJJIIIAA..",
        "...AAIIJJIIAA...",
        "...AAIIJJIIAA...",
        "...AAKKCCKKAA...",
        "...AIIJJJJIIA...",
        "...AIIJJJJIIA...",
        "..AAILJJJJLIAA..",
        "..AILLMMMMLLIA..",
        "...AAAAAAAAAA...",
        "....ANNAANNA....",
        "....ANNAANNA....",
        ".....AA..AA.....",
    ]
    # Give viewer-right hand at x=15 its outline A cleanly (shift inside 0..15):
    frames_rows["pray_2"][4] = "AE.ABEEEEEEBA.EA"
    frames_rows["pray_2"][5] = "AI.ABEFEEFEBA.IA"
    frames_rows["pray_2"][6] = ".AIABEGEEGEBAIA."
    frames_rows["pray_2"][7] = "..AAAHHHHHHAAA.."

    frames_rows["pray_3"] = [
        #0123456789012345
        ".C...AAAAAA...C.",
        "..C.ABBBBBBA.C..",
        "...ABBBCCBBBA...",
        ".A.ABDEEEEDBA.A.",
        "AE.ABEEEEEEBA.EA",
        "AI.ABEFEEFEBA.IA",
        ".AIABEGEEGEBAIA.",
        "..AAAHHHHHHAAA..",
        "...AAIIJJIIAA...",
        "...AAKKCCKKAA...",
        "...AIIJJJJIIA...",
        "..AAILJJJJLIAA..",
        ".AILLMMMMMMLLIA.",
        ".AAAAAAAAAAAAAA.",
        "..ANNA....ANNA..",
        "..ANNA....ANNA..",
        "...AA......AA...",
        "................",
        "................",
        "................",
    ]
    # Ensure pray_3 skirt doesn't float awkwardly too high — hop 2px off y=19 (bottom at y=17)!
    frames_rows["pray_3"] = [
        ".C...AAAAAA...C.",
        "..C.ABBBBBBA.C..",
        "...ABBBCCBBBA...",
        ".A.ABDEEEEDBA.A.",
        "AE.ABEEEEEEBA.EA",
        "AI.ABEFEEFEBA.IA",
        ".AIABEGEEGEBAIA.",
        "..AAAHHHHHHAAA..",
        "...AAIIJJIIAA...",
        "...AAIIJJIIAA...",
        "...AAKKCCKKAA...",
        "...AIIJJJJIIA...",
        "..AAILJJJJLIAA..",
        ".AILLMMMMMMLLIA.",
        ".AAAAAAAAAAAAAA.",
        "..ANNA....ANNA..",
        "..ANNA....ANNA..",
        "...AA......AA...",
        "................",
        "................",
    ]
    # Fix pray_1 outer outline symmetry too:
    frames_rows["pray_1"][4] = "..ABDEEEEEEDBA.."
    frames_rows["pray_1"][5] = "..ABDEFEEFEDBA.."
    frames_rows["pray_1"][6] = "..ABBEGEEGEBBA.."
    # And give pray_1 raised arms happy face look (eyes at y=4!)
    frames_rows["pray_1"][4] = "..ABDEFEEFEDBA.."
    frames_rows["pray_1"][5] = "..ABBEEEEEEBBA.."
    frames_rows["pray_1"][6] = "..ABBEGEEGEBBA.."
    # Wait make sure hair D sideburns stay on row 3-5 nicely:
    frames_rows["pray_1"][3] = "..ABDEEEEEEDBA.."
    frames_rows["pray_1"][4] = "..ABDEFEEFEDBA.."
    frames_rows["pray_1"][5] = "..ABDEEEEEEDBA.."

    # Fix pray_2 & pray_3 outer outline on x=0 and x=15 (put A around E? At 16px wide, head=10px leaves 3px per side: A-E-A fits in cols 0..2 and 13..15! Just put head 10px at cols 3..12!)
    for pname, top_sparkles in [
        ("pray_2", ("..C..AAAAAA..C..", ".C..ABBBBBBA..C.")),
        ("pray_3", (".C...AAAAAA...C.", "..C.ABBBBBBA.C..")),
    ]:
        # Hair rows 2..6 with clean A-E-A hands in cols 0..2 and 13..15
        f = [
            top_sparkles[0],
            top_sparkles[1],
            "...ABBBCCBBBA...",
            "...ABEEEEEEBA...",  # 3..12 = 10px wide! Wait original head is 12px (cols 2..13). Narrowing 1px per side only during raised-arms cheer is super clean & readable!
            "AEAAEEEEEEAAAEA.",  # wait: 0=A,1=E,2=A,3=A,4..9=E,10..11=A,12=A,13=E,14=A -> let's count carefully!
        ]
        if pname == "pray_2":
            frames_rows[pname] = [
                "..C..AAAAAA..C..",
                ".C..ABBBBBBA..C.",
                "...ABBBCCBBBA...",
                ".A.ABEEEEEEBA.A.",
                "AEABBFEEEEFBBAEA",
                "AIABBGEEEEGBBAIA",
                ".AIAAHHHHHHAAIA.",
                "..AAAIIJJIIAAA..",
                "...AAIIJJIIAA...",
                "...AAIIJJIIAA...",
                "...AAKKCCKKAA...",
                "...AIIJJJJIIA...",
                "...AIIJJJJIIA...",
                "..AAILJJJJLIAA..",
                "..AILLMMMMLLIA..",
                "...AAAAAAAAAA...",
                "....ANNAANNA....",
                "....ANNAANNA....",
                ".....AA..AA.....",
                "................",
            ]
            # Wait shift bottom down 1px so feet stay planted at y=19!
            frames_rows[pname] = [
                "..C..AAAAAA..C..",
                ".C..ABBBBBBA..C.",
                "...ABBBCCBBBA...",
                ".A.ABEEEEEEBA.A.",
                "AEABBFEEEEFBBAEA",
                "AIABBGEEEEGBBAIA",
                ".AIAAHHHHHHAAIA.",
                "..AAAIIJJIIAAA..",
                "...AAIIJJIIAA...",
                "...AAIIJJIIAA...",
                "...AAIIJJIIAA...",
                "...AAKKCCKKAA...",
                "...AIIJJJJIIA...",
                "...AIIJJJJIIA...",
                "..AAILJJJJLIAA..",
                "..AILLMMMMLLIA..",
                "...AAAAAAAAAA...",
                "....ANNAANNA....",
                "....ANNAANNA....",
                ".....AA..AA.....",
            ]
        else:
            frames_rows[pname] = [
                ".C...AAAAAA...C.",
                "..C.ABBBBBBA.C..",
                "...ABBBCCBBBA...",
                ".A.ABEEEEEEBA.A.",
                "AEABBFEEEEFBBAEA",
                "AIABBGEEEEGBBAIA",
                ".AIAAHHHHHHAAIA.",
                "..AAAIIJJIIAAA..",
                "...AAIIJJIIAA...",
                "...AAIIJJIIAA...",
                "...AAKKCCKKAA...",
                "...AIIJJJJIIA...",
                "..AAILJJJJLIAA..",
                "..AILLMMMMLLIA..",
                "..ANNAAMMAANNA..",  # rounded skirt hem tucked around raised boots
                "..ANNA.AA.ANNA..",  # soft apron tip between kicked-out boots (no flat shelf)
                "..ANNA....ANNA..",
                "...AA......AA...",
                "................",
                "................",
            ]

    # Wait: in pray_2 and pray_3, y=4 has 'E' at x=1 and x=14 with A at 0 and 15 — wait check x=0..15 of "AEABBFEEEEFBBAEA":
    # 0=A, 1=E, 2=A, 3=B, 4=B, 5=F, 6=E, 7=E, 8=E, 9=E, 10=F, 11=B, 12=B, 13=A, 14=E, 15=A -> PERFECT 100% outlined!
    # Wait check hair row 3: ".A.ABEEEEEEBA.A." -> 0=., 1=A, 2=., 3=A, 4=B, 5..10=E, 11=B, 12=A, 13=., 14=A, 15=. -> cute!
    # Wait fix eyes on y=4: "AEABEFEEEEFEBAEA" gives peach cheeks outside eyes instead of dark hair touching eyes!
    for pname in ("pray_2", "pray_3"):
        frames_rows[pname][3] = ".A.ABEEEEEEBA.A."
        frames_rows[pname][4] = "AEABEFEEEEFEBAEA"
        frames_rows[pname][5] = "AIABEGEEEEGEBAIA"
        # Wait let's make sure skin stays bright under eyes (eyes at x=5,10, skin E at 4,6..9,11) -> 100% cute!

    # Fix male pray_2 and pray_3 outline on x=0,15 & eye-skin spacing too:
    frames_rows["pray_2_male_tmp"] = None  # unused
    ordered_names = [
        "idle_0", "idle_1", "idle_2", "idle_3",
        "walk_0", "walk_1", "walk_2", "walk_3",
        "work_0", "work_1", "work_2", "work_3",
        "pray_0", "pray_1", "pray_2", "pray_3",
    ]
    frames_rows.pop("pray_2_male_tmp", None)
    for name in ordered_names:
        frames_rows[name] = assert_grid(frames_rows[name], 16, 20, palette, f"female.{name}")

    return {
        "schema": "codeart2d.pixelspec.v1",
        "name": "villager_female",
        "canvas": [16, 20],
        "anchor_px": [8, 20],
        "palette": palette,
        "outline": {"mode": "none"},
        "poses": frames_rows,
        "layers": [{"name": "body", "z": 0, "origin": [0, 0], "rows": "idle_0"}],
        "frames": [{"name": n, "layers": {"body": {"rows": n}}} for n in ordered_names],
        "clips": {
            "idle": {"frames": ["idle_0", "idle_1", "idle_2", "idle_3"], "duration_ms": [320, 320, 140, 300], "loop": True},
            "walk": {"frames": ["walk_0", "walk_1", "walk_2", "walk_3"], "duration_ms": 150, "loop": True},
            "work": {"frames": ["work_0", "work_1", "work_2", "work_3"], "duration_ms": [200, 180, 140, 220], "loop": True},
            "pray": {"frames": ["pray_0", "pray_1", "pray_2", "pray_3"], "duration_ms": [280, 200, 240, 220], "loop": True},
        },
    }


def draw_sanctuary_well(evil: bool = False) -> tuple[dict[str, str], list[str]]:
    """Procedurally author a polished 48x48 pixel-art Sanctuary Wishing Well (Good or Evil).

    Harmonized with Bwpixel island/{house,shrine,altar,granary}.png palettes:
      Good: warm weathered limestone + oak timber + shrine-blue shingles + crystal-cyan sacred water + gold crest + mossy tufts
      Evil: cracked dark volcanic obsidian + charred iron-timber + crimson-slate shingles + glowing magma-crimson basin + blood-gold rune + ash/briar tufts
    """
    W, H = 48, 48
    grid = [["." for _ in range(W)] for _ in range(H)]

    if not evil:
        palette = {
            "o": "#181420",  # crisp dark slate-ink outline (zero magenta!)
            # Limestone masonry (harmonized w/ altar.png & house.png)
            "s": "#545863",  # stone deep shadow
            "t": "#78828e",  # stone mid-dark
            "u": "#9faab0",  # stone mid
            "v": "#cbd6da",  # stone light
            "w": "#e7eeee",  # stone specular highlight
            # Timber posts & bucket (harmonized w/ house.png & granary.png)
            "b": "#42231b",  # wood deep shadow
            "c": "#6b402f",  # wood mid-dark
            "d": "#8e5b3c",  # wood mid
            "e": "#b8845a",  # wood highlight
            # Shrine-blue shingled canopy roof (harmonized w/ shrine.png)
            "r": "#283a56",  # roof deep shadow
            "p": "#3e5c82",  # roof mid-dark
            "q": "#5b89ad",  # roof mid
            "x": "#88bdd6",  # roof highlight
            # Sacred crystal-cyan water (harmonized w/ shrine.png crystal!)
            "n": "#1a6880",  # deep water
            "m": "#34a8bf",  # mid water
            "a": "#6ae8df",  # bright glowing water
            "i": "#dcfffc",  # water caustic / crest
            # Golden offering emblem / finial / lantern
            "g": "#996520",  # gold shadow
            "y": "#e4b84a",  # gold mid
            "z": "#fff2a6",  # gold bright glint
            # Moss & sanctuary grass tufts
            "f": "#28562d",  # moss shadow
            "h": "#4b8c40",  # moss mid
            "k": "#88c758",  # moss bright
            # Rope
            "l": "#c9b086",
        }
    else:
        palette = {
            "o": "#120c16",  # obsidian-ink outline
            # Volcanic basalt/obsidian masonry
            "s": "#211d29",  # basalt deep shadow
            "t": "#363042",  # basalt mid-dark
            "u": "#4f465b",  # basalt mid
            "v": "#6f637a",  # basalt light
            "w": "#9586a1",  # basalt specular edge
            # Charred iron-timber posts
            "b": "#1d1319",  # charred wood dark
            "c": "#362026",  # charred wood mid-dark
            "d": "#543038",  # charred wood mid
            "e": "#75464c",  # charred wood highlight
            # Dark crimson-obsidian shingled roof
            "r": "#261019",  # roof deep shadow
            "p": "#4d1826",  # roof mid-dark
            "q": "#7e2434",  # roof mid
            "x": "#b03d4c",  # roof highlight
            # Glowing crimson magma-blood basin
            "n": "#590e1d",  # deep crimson
            "m": "#aa1c2d",  # mid crimson
            "a": "#f0453e",  # bright magma glow
            "i": "#ffc98a",  # hot ember crest
            # Tarnished bronze/hell-gold rune emblem
            "g": "#6e3819",  # bronze shadow
            "y": "#cf7430",  # amber-bronze mid
            "z": "#ffd880",  # ember glint
            # Dead briar / scorched ash tufts
            "f": "#291d22",  # ash dark
            "h": "#4d3234",  # scorched mid
            "k": "#7a443e",  # ember moss tip
            # Dark iron chain/rope
            "l": "#807484",
        }

    def put(x: int, y: int, ch: str) -> None:
        if 0 <= x < W and 0 <= y < H:
            grid[y][x] = ch

    # ------------------------------------------------------------------
    # 1. Curved stepped stone base plinth (y=40..46, grounded cleanly)
    # ------------------------------------------------------------------
    for y in range(40, 47):
        t = (y - 40) / 6.0
        half_w = 15.8 + 2.4 * math.sin(t * math.pi * 0.78)
        if y == 46:
            half_w = 14.0
        for x in range(W):
            dx = (x - 23.5) / half_w
            dy = (y - 43.0) / 3.9
            if dx * dx + dy * dy <= 1.0:
                if y == 40:
                    ch = "v" if x < 24 else "u"
                elif y <= 42:
                    ch = "u" if x < 22 else "t"
                elif y <= 44:
                    ch = "t" if x < 24 else "s"
                else:
                    ch = "s"
                # Staggered plinth stone joints
                if y == 42 and (x % 6 == 0):
                    ch = "s"
                if y == 44 and ((x + 3) % 7 == 0):
                    ch = "s"
                if y == 41 and dx < -0.15 and x % 5 in (1, 2):
                    ch = "w"
                put(x, y, ch)

    # Subtle rounded front step ledge protruding forward
    for y in range(42, 46):
        for x in range(18, 30):
            if y == 42:
                put(x, y, "w" if x < 24 else "v")
            elif y == 43:
                put(x, y, "v" if x < 25 else "u")
            elif y == 44:
                put(x, y, "t" if x not in (18, 29) else "s")
            else:
                put(x, y, "s")

    # ------------------------------------------------------------------
    # 2. Curved stone masonry well drum (y=32..42)
    # ------------------------------------------------------------------
    for y in range(32, 43):
        half_w = 12.6 if y <= 40 else 13.0
        for x in range(W):
            if abs(x - 23.5) <= half_w:
                nx = (x - 23.5) / half_w
                row_band = (y - 32) // 3
                brick_w = 6
                offset = (row_band % 2) * 3
                local_x = (x + offset) % brick_w
                local_y = (y - 32) % 3
                is_mortar = (local_y == 2) or (local_x == 0)

                if nx < -0.45:
                    ch = "w" if local_y == 0 and nx > -0.78 else "v"
                elif nx < 0.0:
                    ch = "v" if local_y == 0 and y < 38 else "u"
                elif nx < 0.50:
                    ch = "u" if local_y == 0 and y < 36 else "t"
                else:
                    ch = "t" if nx < 0.78 else "s"

                # Subtle individual block tint variation
                brick_id = (x + offset) // brick_w + row_band * 7
                if (brick_id % 3 == 0) and ch == "v":
                    ch = "w"
                elif (brick_id % 4 == 0) and ch == "u":
                    ch = "t"
                if local_y == 1 and ch == "w":
                    ch = "v"

                # Mortar grooves
                if is_mortar:
                    ch = "s" if nx > -0.25 else "t"

                # Crisp dark shadow directly beneath overhanging stone rim
                if y == 32:
                    ch = "s" if nx > -0.6 else "t"
                elif y == 33 and nx > 0.3:
                    ch = "s"

                put(x, y, ch)

    # Organic connected carved magma fissure on Evil well drum!
    if evil:
        # Carve dark obsidian fissure wall FIRST so molten core sits recessed inside stone
        right_crack_core = [
            (29, 32, "a"), (29, 33, "i"), (29, 34, "a"),
            (30, 34, "m"), (30, 35, "i"), (30, 36, "a"),
            (31, 36, "m"), (31, 37, "a"), (32, 37, "m"),
            (32, 38, "i"), (32, 39, "a"), (33, 39, "m"),
            (33, 40, "a"), (33, 41, "m"), (34, 41, "m"),
            # Connected hairline branch shooting left across a brick face
            (28, 35, "a"), (27, 35, "m"), (27, 36, "a"), (26, 36, "m"),
        ]
        left_crack_core = [
            (15, 34, "m"), (16, 34, "m"),
            (16, 35, "a"), (16, 36, "m"),
            (17, 36, "a"), (17, 37, "m"),
        ]
        all_crack_coords = {(cx, cy) for cx, cy, _ in right_crack_core + left_crack_core}
        for cx, cy in all_crack_coords:
            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                nx, ny = cx + dx, cy + dy
                if 32 <= ny <= 42 and (nx, ny) not in all_crack_coords and grid[ny][nx] != ".":
                    put(nx, ny, "o")
        for cx, cy, cc in right_crack_core + left_crack_core:
            put(cx, cy, cc)

    # Subtle smaller carved stone medallion crest (integrated into drum, not a bulky belt buckle)
    for y in range(35, 39):
        for x in range(21, 26):
            if (x in (21, 25) and y in (35, 38)):
                continue
            put(x, y, "s")
    if not evil:
        # Subtle carved limestone surround + small sacred cyan-gold droplet inlay
        put(23, 34, "u"); put(22, 35, "t"); put(24, 35, "t")
        put(23, 35, "z")
        put(22, 36, "g"); put(23, 36, "a"); put(24, 36, "y")
        put(22, 37, "g"); put(23, 37, "i"); put(24, 37, "g")
        put(23, 38, "y")
    else:
        # Recessed bronze diamond sigil with glowing ember core
        put(23, 34, "s"); put(23, 35, "y")
        put(22, 36, "g"); put(23, 36, "i"); put(24, 36, "g")
        put(22, 37, "g"); put(23, 37, "a"); put(24, 37, "g")
        put(23, 38, "g")

    # Gentle asymmetric creeping vine / moss tendrils climbing left side of Good drum
    if not evil:
        for vx, vy, vc in [
            (13, 34, "f"), (13, 35, "h"), (14, 35, "k"),
            (13, 36, "h"), (14, 36, "f"), (12, 37, "h"), (13, 37, "k"),
            (12, 38, "f"), (13, 38, "h"), (12, 39, "h"), (13, 39, "f"),
        ]:
            put(vx, vy, vc)

    # ------------------------------------------------------------------
    # 3. Wide elliptical carved stone basin & asymmetric sacred water (y=23..32)
    # ------------------------------------------------------------------
    for y in range(23, 33):
        for x in range(W):
            dx = (x - 23.5) / 14.8
            dy = (y - 27.9) / 4.2
            d = dx * dx + dy * dy
            if d <= 1.0:
                if d >= 0.58:
                    # Rounded outer carved stone rim!
                    if y <= 26:
                        ch = "w" if x < 23 else ("v" if x < 31 else "u")
                    elif y <= 29:
                        ch = "v" if x < 22 else ("u" if x < 30 else "t")
                    else:
                        ch = "v" if x < 19 else ("u" if x < 28 else "t")
                    # Lower beveled lip shadow
                    if y == 31:
                        ch = "t" if x < 21 else "s"
                    # Back rim inner shadow lip
                    if d < 0.70 and y < 27:
                        ch = "s"
                    # Subtle stone rim rivets (no centered mouth highlights)
                    if y == 30 and x in (14, 20, 32):
                        ch = "y" if not evil else "g"
                    put(x, y, ch)
                else:
                    # Asymmetric glowing water / magma pool interior with organic crescent glint
                    if d > 0.37:
                        ch = "n"
                    elif d > 0.18:
                        ch = "m"
                    else:
                        ch = "a"
                    # Shift specular ripple crescent toward sunlit left, softer reflection right
                    if (y == 27 and x in (16, 17, 18, 21, 22)) or (y == 28 and x in (18, 19, 20)):
                        ch = "i"
                    elif (y == 26 and x in (19, 20, 21)) or (y == 29 and x in (20, 21, 22)):
                        ch = "a"
                    # Subtle reflection/shadow right side beneath off-center bucket
                    if x >= 26 and y <= 28 and d > 0.20:
                        ch = "n"
                    put(x, y, ch)

    # Dark curved rim-under-lip line for crisp 3D overhang pop!
    for x in range(11, 37):
        dx = (x - 23.5) / 14.8
        if abs(dx) < 0.87:
            if evil and x in (28, 29, 30):
                # Keep evil magma fissure cleanly meeting the basin under-lip
                put(x, 32, "a" if x == 29 else "o")
            else:
                put(x, 32, "o" if abs(dx) > 0.55 else "s")

    # ------------------------------------------------------------------
    # 4. Wide arched open timber pillars + slim windlass + off-center rope & bucket
    # ------------------------------------------------------------------
    # Slim 3px timber support pillars (x=11..13, 34..36) widening the open archway!
    for px in (11, 34):
        for y in range(15, 28):
            put(px, y, "o" if px == 11 else "d")
            put(px + 1, y, "e" if px == 11 else "c")
            put(px + 2, y, "d" if px == 11 else "b")
            if px == 34:
                put(px + 2, y, "o")
            if y in (16, 25):
                put(px + 1, y, "y" if not evil else "g")
        # Pillar foot seated cleanly on rim
        for bx in range(px, px + 3):
            put(bx, 27, "o" if bx in (px, px + 2) else "b")
        put(px + 1, 26, "g")

    # Smooth curved arched wooden brackets under canopy opening (eliminates boxy square holes!)
    arch_offsets = [
        # (dx from inner pillar edge, vertical drop below y=15)
        (0, 4), (0, 3), (0, 2), (0, 1),
        (1, 3), (1, 2), (1, 1),
        (2, 2), (2, 1),
        (3, 1), (4, 1), (5, 0),
    ]
    for adx, ady in arch_offsets:
        ly = 15 + ady
        lx = 14 + adx
        rx = 33 - adx
        is_edge = (ady >= 3 and adx == 0) or (ady == 2 and adx == 1) or (ady == 1 and adx in (2, 3, 4))
        put(lx, ly, "d" if not is_edge else "c")
        put(rx, ly, "c" if not is_edge else "b")

    # Slim horizontal windlass axle (y=17..18) + compact crank attached to right pillar
    for x in range(14, 34):
        put(x, 17, "e" if x < 23 else "d")
        put(x, 18, "c" if x % 2 == 0 else "b")
    # Compact iron/wood crank cleanly attached directly to right post (no detached floating nubs)
    put(37, 17, "y" if not evil else "g")
    put(37, 18, "d")
    put(38, 18, "c")
    put(38, 19, "b")

    # Small neat OFF-CENTER rope coil on right side of windlass (breaks bilateral face symmetry!)
    for rx in (27, 28, 29):
        put(rx, 17, "l")
        put(rx, 18, "l" if rx == 28 else "g")
    # Thin clear 1px vertical rope line hanging down cleanly to the off-center bucket
    for y in range(19, 23):
        put(28, y, "l")

    # Slightly angled wooden bucket resting off-center on the front-right stone rim (x=25..30, y=22..26)
    # Dark rim & glowing liquid glimpse inside bucket mouth
    put(26, 21, "o"); put(27, 21, "l"); put(28, 21, "l"); put(29, 21, "o")
    put(25, 22, "o"); put(26, 22, "a"); put(27, 22, "i"); put(28, 22, "a"); put(29, 22, "n"); put(30, 22, "o")
    # Wooden bucket staves (subtle tilt shading)
    for y in (23, 24, 25):
        put(25, y, "o")
        put(26, y, "e")
        put(27, y, "d")
        put(28, y, "d")
        put(29, y, "c")
        put(30, y, "b")
        put(31, y, "o")
    # Iron/brass hoop band & dark bottom separating bucket from water rim
    for x in range(26, 31):
        put(x, 24, "y" if x in (27, 28) else "g")
        put(x, 26, "o")

    # ------------------------------------------------------------------
    # 5. Curved tiered shingled canopy roof (y=6..15, shifted 1px down for row-0 padding!)
    # ------------------------------------------------------------------
    for y in range(6, 16):
        t = (y - 6) / 9.0
        half_w = 3.8 + 16.0 * (t ** 0.86)
        if y == 14:
            half_w = 19.6
        if y == 15:
            half_w = 18.2
        for x in range(W):
            dx = x - 23.5
            if abs(dx) <= half_w:
                nx = dx / max(half_w, 1.0)
                if y == 15:
                    # Arched fascia beam: curve underside up smoothly across middle bay (x=15..32)
                    if abs(dx) < 8.5:
                        continue
                    ch = "d" if dx < 0 else "b"
                    if x in (11, 13, 34, 36):
                        ch = "c" if dx < 0 else "b"
                elif y == 14:
                    # Upturned eave trim lip (warm arched roof lip visible across opening)
                    ch = "x" if nx < -0.15 else ("q" if nx < 0.35 else "p")
                    if abs(dx) < 8.5:
                        # Underside of curved wooden arch roof edge
                        ch = "e" if dx < 0 else "d"
                    elif abs(nx) > 0.88:
                        ch = "y" if not evil else "g"
                else:
                    # Warm staggered rounded scallop shingles!
                    course = (y - 6) // 2
                    sc_off = (course % 2) * 2
                    sx = (x + sc_off) % 4
                    sy = (y - 6) % 2
                    if nx < -0.42:
                        base_c = "x"
                    elif nx < -0.02:
                        base_c = "q"
                    elif nx < 0.45:
                        base_c = "p"
                    else:
                        base_c = "r"
                    sh_dark = {"x": "q", "q": "p", "p": "r", "r": "r"}
                    sh_hi = {"x": "x", "q": "x", "p": "q", "r": "p"}
                    if sy == 1 and sx in (0, 3):
                        ch = sh_dark[base_c]
                    elif sy == 0 and sx == 1 and nx < 0.3:
                        ch = sh_hi[base_c]
                    else:
                        ch = base_c
                    # Subtle tapered golden ridge cap (narrower near peak)
                    if abs(dx) <= (0.8 if y < 11 else 0.9):
                        ch = "z" if y <= 7 else ("y" if dx < 0 else "g")
                    elif y == 13 and abs(dx) <= 1.6:
                        ch = "y" if dx < 0 else "g"
                put(x, y, ch)

    # Clean upturned roof eave tips (connected firmly to y=14 eave edge; zero dangling nubs below!)
    if not evil:
        put(4, 13, "y"); put(5, 13, "z"); put(43, 13, "g"); put(42, 13, "y")
    else:
        put(4, 13, "v"); put(5, 13, "w"); put(43, 13, "s"); put(42, 13, "v")

    # ------------------------------------------------------------------
    # 6. Decorative finial spire on roof peak (y=2..5 -> outline at y=1, row 0 transparent!)
    # ------------------------------------------------------------------
    if not evil:
        put(23, 2, "z"); put(24, 2, "z")
        put(22, 3, "y"); put(23, 3, "z"); put(24, 3, "i"); put(25, 3, "y")
        put(22, 4, "g"); put(23, 4, "y"); put(24, 4, "y"); put(25, 4, "g")
        put(21, 5, "y"); put(22, 5, "g"); put(23, 5, "y"); put(24, 5, "g"); put(25, 5, "g"); put(26, 5, "y")
    else:
        put(23, 2, "z"); put(24, 2, "a")
        put(23, 3, "a"); put(24, 3, "m")
        put(21, 4, "v"); put(23, 4, "y"); put(24, 4, "y"); put(26, 4, "u")
        put(21, 5, "t"); put(22, 5, "v"); put(23, 5, "g"); put(24, 5, "g"); put(25, 5, "u"); put(26, 5, "s")

    # ------------------------------------------------------------------
    # 7. Ground-base lush moss & tiny flowers (Good) / briar & ash (Evil)
    # ------------------------------------------------------------------
    for x, y, c in [
        (7, 42, "h"), (8, 41, "k"), (8, 42, "h"), (9, 42, "k"), (9, 43, "f"),
        (7, 43, "f"), (8, 43, "h"), (10, 43, "h"), (10, 44, "f"), (11, 44, "h"),
        (12, 44, "k"), (13, 45, "f"), (12, 45, "f"), (11, 45, "h"),
        (9, 41, "z" if not evil else "a"),
        (12, 43, "i" if not evil else "m"),
    ]:
        put(x, y, c)
    for x, y, c in [
        (39, 42, "h"), (38, 41, "k"), (38, 42, "h"), (37, 42, "k"), (37, 43, "f"),
        (39, 43, "f"), (40, 43, "f"), (36, 43, "h"), (36, 44, "f"), (35, 44, "h"),
        (34, 44, "k"), (34, 45, "f"), (35, 45, "f"), (36, 45, "f"),
        (39, 41, "z" if not evil else "a"),
        (35, 43, "a" if not evil else "m"),
    ]:
        put(x, y, c)
    for x, y, c in [
        (13, 40, "h"), (13, 41, "k"), (14, 41, "f"),
        (34, 40, "f"), (34, 41, "h"),
    ]:
        put(x, y, c)

    # ------------------------------------------------------------------
    # 8. Crisp 1px exterior dark ink outline (4-neighbor, row 0 stays transparent!)
    # ------------------------------------------------------------------
    out_grid = [row[:] for row in grid]
    for y in range(H):
        for x in range(W):
            if grid[y][x] != ".":
                continue
            for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if 0 <= nx < W and 0 <= ny < H and grid[ny][nx] != ".":
                    out_grid[y][x] = "o"
                    break

    # Grounded curved shadow edge along bottom center (reaches y=47 cleanly!)
    for x in range(13, 35):
        if out_grid[46][x] != ".":
            out_grid[47][x] = "o"

    # ------------------------------------------------------------------
    # 9. Soft rising water wisps (Good) / ember steam wisps (Evil) above the pool rim
    #    (Painted AFTER outline pass so they glow softly without dark boxes!)
    # ------------------------------------------------------------------
    wisps = (
        [
            # Slender staggered mist wisps drifting vertically off the sacred water
            (17, 24, "a"), (17, 23, "i"), (18, 22, "a"), (18, 20, "i"),
            (21, 23, "a"), (21, 22, "i"), (22, 21, "a"),
            (23, 19, "i"),
        ]
        if not evil
        else [
            # Slender drifting heat wisps & rising embers above the crimson pool
            (17, 24, "m"), (17, 23, "a"), (18, 22, "i"), (18, 20, "z"),
            (21, 23, "m"), (21, 22, "a"), (22, 21, "i"),
            (23, 19, "a"),
        ]
    )
    for sx, sy, sc in wisps:
        if out_grid[sy][sx] == ".":
            out_grid[sy][sx] = sc

    rows = ["".join(r) for r in out_grid]
    rows = assert_grid(rows, W, H, palette, "sanctuary_well_evil" if evil else "sanctuary_well")
    return palette, rows


def build_well_spec(evil: bool = False) -> dict:
    name = "sanctuary_well_evil" if evil else "sanctuary_well"
    palette, rows = draw_sanctuary_well(evil=evil)
    return {
        "schema": "codeart2d.pixelspec.v1",
        "name": name,
        "canvas": [48, 48],
        "anchor_px": [24, 48],
        "palette": palette,
        "outline": {"mode": "none"},
        "layers": [{"name": "building", "z": 0, "origin": [0, 0], "rows": rows}],
    }


def run_render_pixelspec(spec_path: Path, out_subdir: Path) -> None:
    if out_subdir.exists():
        shutil.rmtree(out_subdir)
    cmd = [
        sys.executable,
        str(RENDER_PIXELSPEC),
        "--spec", str(spec_path),
        "--output-dir", str(out_subdir),
        "--variants", "base",
        "--strict-qc",
    ]
    res = subprocess.run(cmd, cwd="/tmp/bw-art-pack", capture_output=True, text=True)
    if res.returncode != 0:
        print(f"ERROR rendering {spec_path.name}:\nSTDOUT: {res.stdout}\nSTDERR: {res.stderr}")
        raise RuntimeError(f"render_pixelspec failed for {spec_path.name} (exit {res.returncode})")
    print(f"Rendered {spec_path.name}: {res.stdout.strip()}")


def pack_villager_sheet(frames_dir: Path, out_path: Path, scale: int = 8) -> dict:
    row_names = ["idle", "walk", "work", "pray"]
    cols, rows_n = 4, 4
    lw, lh = 16, 20
    cw, ch = lw * scale, lh * scale
    sheet = Image.new("RGBA", (cw * cols, ch * rows_n), (0, 0, 0, 0))
    for r, rname in enumerate(row_names):
        for c in range(cols):
            fpath = frames_dir / f"{rname}_{c}.png"
            im = Image.open(fpath).convert("RGBA")
            assert im.size == (lw, lh), f"{fpath}: expected {(lw, lh)}, got {im.size}"
            up = im.resize((cw, ch), Image.Resampling.NEAREST)
            sheet.paste(up, (c * cw, r * ch))
    sheet.save(out_path, "PNG")
    return {
        "cols": cols,
        "rows": rows_n,
        "cellW": cw,
        "cellH": ch,
        "logicalW": lw,
        "logicalH": lh,
        "scale": scale,
        "anchorX": cw // 2,
        "anchorY": ch,
        "rowNames": row_names,
        "w": sheet.width,
        "h": sheet.height,
    }


def upscale_well(frame_path: Path, out_path: Path, scale: int = 4) -> dict:
    im = Image.open(frame_path).convert("RGBA")
    lw, lh = im.size
    up = im.resize((lw * scale, lh * scale), Image.Resampling.NEAREST)
    up.save(out_path, "PNG")
    return {
        "cols": 1,
        "rows": 1,
        "cellW": up.width,
        "cellH": up.height,
        "logicalW": lw,
        "logicalH": lh,
        "scale": scale,
        "anchorX": up.width // 2,
        "anchorY": up.height,
        "w": up.width,
        "h": up.height,
    }


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def run_pixel_qa(png_path: Path, palette_spec: Path) -> dict:
    cmd = [
        sys.executable,
        str(PIXEL_QA),
        "--input", str(png_path),
        "--palette", str(palette_spec),
        "--detect-grid",
        "--strict",
    ]
    res = subprocess.run(cmd, cwd="/tmp/bw-art-pack", capture_output=True, text=True)
    # Also run without --strict? We want --strict to pass!
    out = res.stdout.strip()
    if res.returncode != 0:
        print(f"PIXEL_QA WARN/FAIL on {png_path.name} (exit {res.returncode}):\nSTDOUT: {out}\nSTDERR: {res.stderr}")
    else:
        print(f"PIXEL_QA PASS on {png_path.name}: {out}")
    return {"exit": res.returncode, "stdout": out, "stderr": res.stderr.strip()}


def make_checker(w: int, h: int, tile: int = 12, c1=(215, 220, 228, 255), c2=(178, 186, 198, 255)) -> Image.Image:
    arr = np.zeros((h, w, 4), dtype=np.uint8)
    ys, xs = np.indices((h, w))
    mask = ((xs // tile) + (ys // tile)) % 2 == 0
    arr[mask] = c1
    arr[~mask] = c2
    return Image.fromarray(arr, "RGBA")


def composite_on_bg(img: Image.Image, bg_color: tuple[int, int, int, int] | None = None) -> Image.Image:
    if bg_color is None:
        bg = make_checker(img.width, img.height)
    else:
        bg = Image.new("RGBA", img.size, bg_color)
    bg.alpha_composite(img)
    return bg


def make_review_images() -> None:
    REVIEW_DIR.mkdir(parents=True, exist_ok=True)
    # 1. Villager sheets side-by-side on checker, dark, and light grass-ish bg
    for name in ("villager_male", "villager_female"):
        sheet = Image.open(OUT_DIR / f"{name}_sheet.png").convert("RGBA")
        orig = Image.open(GGD_ASSETS / f"{name}.png").convert("RGBA")
        f0 = sheet.crop((0, 0, 128, 160))

        # Exact Frame 0 pixel match check!
        a0 = np.array(f0)
        ao = np.array(orig)
        diff_px = int(np.any(a0 != ao, axis=-1).sum())
        print(f"FRAME0_DIFF {name}: {diff_px} differing pixels out of {128*160}")

        # Build labeled review sheet (checker + dark grass bg)
        pad = 24
        cw, ch = 128, 160
        row_labels = ["idle", "walk", "work", "pray"]
        bg_dark = Image.new("RGBA", (sheet.width + 100, sheet.height + 60), (42, 66, 48, 255))
        draw = ImageDraw.Draw(bg_dark)
        # Checker grid behind sprites
        checker = make_checker(sheet.width, sheet.height, tile=16, c1=(58, 92, 62, 255), c2=(46, 76, 50, 255))
        bg_dark.alpha_composite(checker, (80, 40))
        bg_dark.alpha_composite(sheet, (80, 40))
        for c in range(4):
            draw.text((80 + c * cw + 46, 16), f"f{c}", fill=(255, 255, 220, 255))
        for r, rl in enumerate(row_labels):
            draw.text((14, 40 + r * ch + 72), rl, fill=(255, 255, 220, 255))
            # Draw cell separator lines
            draw.line([(80, 40 + r * ch), (80 + sheet.width, 40 + r * ch)], fill=(255, 255, 255, 90))
            # Ground baseline at y=160 inside cell
            draw.line([(80, 40 + (r + 1) * ch - 1), (80 + sheet.width, 40 + (r + 1) * ch - 1)], fill=(255, 220, 80, 140))
        for c in range(5):
            draw.line([(80 + c * cw, 40), (80 + c * cw, 40 + sheet.height)], fill=(255, 255, 255, 90))
        bg_dark.save(REVIEW_DIR / f"{name}_sheet_review.png", "PNG")

        # Side-by-side Frame 0 vs Original (2x zoomed)
        zoom = 2
        ow, oh = orig.width * zoom, orig.height * zoom
        comp = Image.new("RGBA", (ow * 2 + pad * 3, oh + 60), (32, 36, 44, 255))
        cd = ImageDraw.Draw(comp)
        comp.alpha_composite(composite_on_bg(orig.resize((ow, oh), Image.Resampling.NEAREST)), (pad, 40))
        comp.alpha_composite(composite_on_bg(f0.resize((ow, oh), Image.Resampling.NEAREST)), (pad * 2 + ow, 40))
        cd.text((pad, 14), f"Original {name}.png", fill=(220, 255, 220, 255))
        cd.text((pad * 2 + ow, 14), f"Sheet f0 (diff={diff_px} px)", fill=(220, 255, 220, 255))
        comp.save(REVIEW_DIR / f"{name}_f0_compare.png", "PNG")

    # 2. Sanctuary Wells side-by-side on checker, dark, and bright sky/grass alongside island/shrine.png
    well_good = Image.open(OUT_DIR / "sanctuary_well.png").convert("RGBA")
    well_evil = Image.open(OUT_DIR / "sanctuary_well_evil.png").convert("RGBA")
    shrine = Image.open(GGD_ASSETS / "island" / "shrine.png").convert("RGBA")
    house = Image.open(GGD_ASSETS / "island" / "house.png").convert("RGBA")

    # Big 2x review of both wells on checker + grass + dark
    w2 = 384
    panel = Image.new("RGBA", (w2 * 2 + 60, w2 + 80), (28, 32, 42, 255))
    pd = ImageDraw.Draw(panel)
    panel.alpha_composite(composite_on_bg(well_good.resize((w2, w2), Image.Resampling.NEAREST)), (20, 50))
    panel.alpha_composite(composite_on_bg(well_evil.resize((w2, w2), Image.Resampling.NEAREST)), (w2 + 40, 50))
    pd.text((20, 20), "sanctuary_well.png (192x192 @ 2x)", fill=(180, 255, 245, 255))
    pd.text((w2 + 40, 20), "sanctuary_well_evil.png (192x192 @ 2x)", fill=(255, 190, 180, 255))
    panel.save(REVIEW_DIR / "sanctuary_wells_zoom.png", "PNG")

    # Scale harmony lineup next to island/shrine.png and island/house.png on grass bg
    lineup = Image.new("RGBA", (920, 280), (74, 122, 68, 255))
    ld = ImageDraw.Draw(lineup)
    items = [
        ("house.png", house),
        ("shrine.png", shrine),
        ("sanctuary_well.png", well_good),
        ("sanctuary_well_evil.png", well_evil),
    ]
    x_cursor = 24
    ground_y = 250
    ld.line([(0, ground_y), (920, ground_y)], fill=(255, 240, 120, 160))
    for label, im in items:
        lineup.alpha_composite(im, (x_cursor, ground_y - im.height))
        ld.text((x_cursor + 10, 16), label, fill=(255, 255, 235, 255))
        x_cursor += im.width + 32
    lineup.save(REVIEW_DIR / "village_buildings_lineup.png", "PNG")


def verify_binary_alpha_and_magenta(path: Path) -> dict:
    arr = np.array(Image.open(path).convert("RGBA"))
    a = arr[:, :, 3]
    semi = int(((a > 0) & (a < 255)).sum())
    opaque = a == 255
    r, g, b = arr[:, :, 0].astype(int), arr[:, :, 1].astype(int), arr[:, :, 2].astype(int)
    magenta = int((opaque & (r >= 200) & (b >= 200) & (g <= 80)).sum())
    pink_bleed = int((opaque & (r >= 180) & (b >= 130) & (r - g >= 70) & (b - g >= 50)).sum())
    return {
        "semiAlpha": semi,
        "strictMagenta": magenta,
        "pinkBleed": pink_bleed,
        "uniqueColors": int(len(np.unique(arr[opaque][:, :3], axis=0))) if opaque.any() else 0,
    }


def main() -> None:
    SOURCE_DIR.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    RENDER_WORK.mkdir(parents=True, exist_ok=True)

    palettes_data = json.loads(PALETTES_JSON.read_text(encoding="utf-8"))

    # 1. Write PixelSpec JSONs
    specs = {
        "villager_male": build_villager_male_spec(palettes_data),
        "villager_female": build_villager_female_spec(palettes_data),
        "sanctuary_well": build_well_spec(evil=False),
        "sanctuary_well_evil": build_well_spec(evil=True),
    }
    spec_paths: dict[str, Path] = {}
    for name, spec in specs.items():
        sp = SOURCE_DIR / f"{name}.pixelspec.json"
        sp.write_text(json.dumps(spec, indent=2) + "\n", encoding="utf-8")
        spec_paths[name] = sp
        print(f"Wrote {sp}")

    # 2. Render every spec via ASF render_pixelspec.py --strict-qc
    for name, sp in spec_paths.items():
        run_render_pixelspec(sp, RENDER_WORK / name)

    # 3. Pack final outputs into /tmp/bw-art-pack/village/
    manifest_assets: dict[str, dict] = {}

    for vname in ("villager_male", "villager_female"):
        out_png = OUT_DIR / f"{vname}_sheet.png"
        meta = pack_villager_sheet(RENDER_WORK / vname / "base" / "frames", out_png, scale=8)
        stats = verify_binary_alpha_and_magenta(out_png)
        qa = run_pixel_qa(out_png, spec_paths[vname])
        manifest_assets[f"{vname}_sheet.png"] = {
            **meta,
            "bytes": out_png.stat().st_size,
            "sha256": sha256_file(out_png),
            "sourceSpec": f"source/village/{vname}.pixelspec.json",
            "provenance": PROVENANCE,
            "qa": stats,
            "pixelQaExit": qa["exit"],
        }

    for wname in ("sanctuary_well", "sanctuary_well_evil"):
        out_png = OUT_DIR / f"{wname}.png"
        meta = upscale_well(RENDER_WORK / wname / "base" / "frames" / f"{wname}.png", out_png, scale=4)
        stats = verify_binary_alpha_and_magenta(out_png)
        qa = run_pixel_qa(out_png, spec_paths[wname])
        manifest_assets[f"{wname}.png"] = {
            **meta,
            "bytes": out_png.stat().st_size,
            "sha256": sha256_file(out_png),
            "sourceSpec": f"source/village/{wname}.pixelspec.json",
            "provenance": PROVENANCE,
            "qa": stats,
            "pixelQaExit": qa["exit"],
        }

    # 4. Write village_manifest.json
    manifest = {
        "schema": "bw.village_art_manifest.v1",
        "provenance": PROVENANCE,
        "assets": manifest_assets,
    }
    manifest_path = OUT_DIR / "village_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {manifest_path}")

    # 5. Generate zoomed QA visual review images
    make_review_images()
    print("Done generating review images.")


if __name__ == "__main__":
    main()
