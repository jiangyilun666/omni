#!/usr/bin/env python
"""Compose a contact sheet from captured frames.

Used by tools/motion-capture.cjs. Keeping it in Python means the Node-side tool needs no
image dependency, and the bundled interpreter already ships Pillow.

    python tools/motion-sheet.py out.png 4 frame-00.png frame-01.png ...
"""
from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageDraw

def main(argv: list[str]) -> int:
    if len(argv) < 4:
        print("usage: motion-sheet.py <out.png> <columns> <frame...>", file=sys.stderr)
        return 2

    out = Path(argv[1])
    columns = max(1, int(argv[2]))
    frames = [Path(p) for p in argv[3:] if Path(p).exists()]
    if not frames:
        print("no frames", file=sys.stderr)
        return 2

    thumbs = [Image.open(f).convert("RGB") for f in frames]
    width = 320
    scale = [t.resize((width, int(t.height * width / t.width))) for t in thumbs]
    cell_h = max(t.height for t in scale) + 18
    rows = (len(scale) + columns - 1) // columns

    sheet = Image.new("RGB", (columns * width, rows * cell_h), (250, 250, 249))
    draw = ImageDraw.Draw(sheet)
    for index, thumb in enumerate(scale):
        x = (index % columns) * width
        y = (index // columns) * cell_h
        sheet.paste(thumb, (x, y))
        draw.text((x + 6, y + cell_h - 14), f"frame {index:02d}", fill=(116, 116, 111))

    out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out, optimize=True)
    print(f"[motion] contact sheet: {out} ({sheet.width}x{sheet.height}, {len(scale)} frames)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
