"""Self-check for the Strava heatmap proxy in api_app (no network).

Run directly: python test_strava_tiles.py
"""

from types import SimpleNamespace as NS

from fastapi import HTTPException

from api_app import strava_tile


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

print("ok")
