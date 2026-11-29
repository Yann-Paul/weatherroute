"""Self-check for the Strava heatmap proxy in api_app (no network).

Run directly: python test_strava_tiles.py
"""

import io
from types import SimpleNamespace as NS

from fastapi import HTTPException
from PIL import Image

from api_app import _colorize_heat, strava_tile


def png(im):
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def status(headers):
    try:
        strava_tile(12, 2201, 1349, NS(headers=headers))
    except HTTPException as e:
        return e.status_code
    raise AssertionError("expected HTTPException")


# Without the viewer's own cookie nothing is fetched; oversized values are refused.
assert status({}) == 401
assert status({"x-strava-cookie": "   "}) == 401
assert status({"x-strava-cookie": "a=" + "x" * 9000}) == 400

# Strava tiles are opaque grayscale: black -> transparent, faint paths lifted, hot -> opaque red.
tile = Image.new("L", (4, 4), 0)
tile.putpixel((1, 1), 16)
tile.putpixel((2, 2), 243)
out = Image.open(io.BytesIO(_colorize_heat(png(tile))))
assert out.mode == "RGBA"
assert out.getpixel((0, 0))[3] == 0
assert out.getpixel((1, 1))[3] >= 60, out.getpixel((1, 1))
r, g, b, a = out.getpixel((2, 2))
assert a >= 245 and r >= 250 and g == b < 100, (r, g, b, a)

print("ok")
