#!/usr/bin/env python3
"""Extract orthogonal wall bands and exterior opening gaps from a raster floor plan.

Uses macOS `sips` (or a pre-converted BMP) + Python stdlib `struct` (no PIL/numpy).
Calibrates pixel runs against known exterior building dimensions (`--width-cm`, `--height-cm`)
and reports wall centerlines, thicknesses, and exterior opening gaps in CLI Y-up centimetres.
"""

from __future__ import annotations

import argparse
import json
import os
import struct
import subprocess
import sys
import tempfile


def load_bmp(path: str) -> tuple[int, int, int, int, bool, bytes]:
    with open(path, "rb") as f:
        data = f.read()
    offset = struct.unpack_from("<I", data, 10)[0]
    width = struct.unpack_from("<i", data, 18)[0]
    raw_height = struct.unpack_from("<i", data, 22)[0]
    bpp = struct.unpack_from("<H", data, 28)[0]
    top_down = raw_height < 0
    height = abs(raw_height)
    bytes_per_px = bpp // 8
    row_stride = ((width * bytes_per_px + 3) // 4) * 4
    return width, height, offset, row_stride, top_down, data


def find_runs(counts: list[int], threshold: int) -> list[tuple[int, int, int]]:
    runs: list[tuple[int, int, int]] = []
    in_run = False
    start = 0
    for i, c in enumerate(counts):
        if c >= threshold and not in_run:
            in_run = True
            start = i
        elif c < threshold and in_run:
            in_run = False
            runs.append((start, i - 1, max(counts[start:i])))
    if in_run:
        runs.append((start, len(counts) - 1, max(counts[start:])))
    return runs


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True, help="Path to PNG/JPG/BMP floor plan image")
    parser.add_argument("--width-cm", type=float, required=True, help="Known exterior X width in cm")
    parser.add_argument("--height-cm", type=float, required=True, help="Known exterior Y depth in cm")
    parser.add_argument("--dark-sum", type=int, default=180, help="R+G+B threshold for wall fill (default 180)")
    parser.add_argument("--min-run-px", type=int, default=140, help="Min dark pixels along axis to count as a wall band")
    parser.add_argument("--x-max-frac", type=float, default=0.68, help="Clip search right edge (0..1) to exclude legends")
    parser.add_argument("--y-min-frac", type=float, default=0.15, help="Clip search top edge (0..1)")
    parser.add_argument("--y-max-frac", type=float, default=0.90, help="Clip search bottom edge (0..1)")
    args = parser.parse_args()

    tmp_bmp: str | None = None
    bmp_path = args.image
    if not bmp_path.lower().endswith(".bmp"):
        fd, tmp_bmp = tempfile.mkstemp(suffix=".bmp", prefix="extract_walls_")
        os.close(fd)
        res = subprocess.run(
            ["sips", "-s", "format", "bmp", args.image, "--out", tmp_bmp],
            capture_output=True,
            text=True,
        )
        if res.returncode != 0 or not os.path.exists(tmp_bmp) or os.path.getsize(tmp_bmp) == 0:
            sys.stderr.write(f"sips conversion failed: {res.stderr or res.stdout}\n")
            return 2
        bmp_path = tmp_bmp

    try:
        width, height, offset, row_stride, top_down, data = load_bmp(bmp_path)
        bpp = struct.unpack_from("<H", data, 28)[0]
        bytes_per_px = bpp // 8

        def is_dark(x: int, y: int) -> bool:
            row = y if top_down else (height - 1 - y)
            idx = offset + row * row_stride + x * bytes_per_px
            return (data[idx] + data[idx + 1] + data[idx + 2]) < args.dark_sum

        x_max = int(width * args.x_max_frac)
        y_min = int(height * args.y_min_frac)
        y_max = int(height * args.y_max_frac)

        col_counts = [sum(1 for y in range(y_min, y_max) if is_dark(x, y)) for x in range(x_max)]
        row_counts = [sum(1 for x in range(x_max) if is_dark(x, y)) for y in range(y_min, y_max)]

        v_bands = find_runs(col_counts, args.min_run_px)
        h_bands = [(s + y_min, e + y_min, m) for s, e, m in find_runs(row_counts, args.min_run_px)]

        if len(v_bands) < 2 or len(h_bands) < 2:
            sys.stderr.write("Could not detect outer building wall bands; adjust clip/thresholds.\n")
            return 1

        x0, x1 = v_bands[0][0], v_bands[-1][1]
        y0, y1 = h_bands[0][0], h_bands[-1][1]
        sx = args.width_cm / (x1 - x0 + 1)
        sy = args.height_cm / (y1 - y0 + 1)

        def to_cm_x(px: float) -> float:
            return round((px - x0) * sx, 1)

        def to_cm_y(py: float) -> float:
            return round((y1 - py) * sy, 1)

        def gaps_h(py: int) -> list[dict[str, float]]:
            gaps: list[dict[str, float]] = []
            in_g = False
            st = 0
            for x in range(x0, x1 + 1):
                d = is_dark(x, py)
                if not d and not in_g:
                    in_g = True
                    st = x
                elif d and in_g:
                    in_g = False
                    if x - st >= 15:
                        gaps.append({"startCm": to_cm_x(st), "endCm": to_cm_x(x - 1), "widthCm": round((x - st) * sx, 1)})
            return gaps

        def gaps_v(px: int) -> list[dict[str, float]]:
            gaps: list[dict[str, float]] = []
            in_g = False
            st = 0
            for y in range(y0, y1 + 1):
                d = is_dark(px, y)
                if not d and not in_g:
                    in_g = True
                    st = y
                elif d and in_g:
                    in_g = False
                    if y - st >= 15:
                        gaps.append({"startCm": to_cm_y(y - 1), "endCm": to_cm_y(st), "widthCm": round((y - st) * sy, 1)})
            return gaps

        out = {
            "imagePx": {"width": width, "height": height},
            "outerBoxPx": {"x0": x0, "x1": x1, "y0": y0, "y1": y1},
            "scaleCmPerPx": {"x": round(sx, 5), "y": round(sy, 5)},
            "verticalWallsCm": [
                {
                    "minCm": to_cm_x(s),
                    "maxCm": to_cm_x(e),
                    "centerCm": to_cm_x((s + e) / 2),
                    "thicknessCm": round((e - s + 1) * sx, 1),
                }
                for s, e, _ in v_bands
            ],
            "horizontalWallsCm": [
                {
                    "minCm": to_cm_y(e),
                    "maxCm": to_cm_y(s),
                    "centerCm": to_cm_y((s + e) / 2),
                    "thicknessCm": round((e - s + 1) * sy, 1),
                }
                for s, e, _ in h_bands
            ],
            "exteriorGapsCm": {
                "north": gaps_h((h_bands[0][0] + h_bands[0][1]) // 2),
                "south": gaps_h((h_bands[-1][0] + h_bands[-1][1]) // 2),
                "west": gaps_v((v_bands[0][0] + v_bands[0][1]) // 2),
                "east": gaps_v((v_bands[-1][0] + v_bands[-1][1]) // 2),
            },
        }
        print(json.dumps(out, indent=2))
        return 0
    finally:
        if tmp_bmp and os.path.exists(tmp_bmp):
            os.remove(tmp_bmp)


if __name__ == "__main__":
    raise SystemExit(main())
