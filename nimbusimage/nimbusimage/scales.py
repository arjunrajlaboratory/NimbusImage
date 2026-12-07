"""Which pixel size a dataset uses: a port of ``resolvePixelSize`` in
``src/utils/scales.ts``, so scripts, the MCP server and the workers they
start measure with the same pixel size the app draws its scale bar with.

A collection (configuration) can hold datasets with different pixel sizes
(binning, objectives, stitched downsamples), so its single pixel size cannot
be right for all of them. The order is:

1. the caller's own view override (``datasetView.scales.pixelSize``);
2. the file's calibration (large_image ``mm_x``/``mm_y``), unless the
   configuration's ``pixelSizePolicy`` is ``"collection"``;
3. the configuration's pixel size.
"""

from __future__ import annotations

import math

# What the app has stored for "no calibration": 0, null, or (in old
# configurations) a 1 m placeholder.
_PLACEHOLDER_PIXEL_SIZE = {"value": 1, "unit": "m"}
# Every spelling the app accepts (normalizeLengthUnit in
# src/utils/dimensionLabels.ts), mapped to the app's own unit.
_UNIT_SPELLINGS = {
    "nm": "nm", "nanometer": "nm", "nanometers": "nm",
    "µm": "µm", "um": "µm", "micron": "µm", "microns": "µm",
    "micrometer": "µm", "micrometers": "µm",
    "mm": "mm", "millimeter": "mm", "millimeters": "mm",
    "m": "m", "meter": "m", "meters": "m",
}
_TO_METERS = {"m": 1.0, "mm": 1e-3, "µm": 1e-6, "nm": 1e-9}
# The unknown marker (unknownPixelSize in src/utils/scales.ts).
UNKNOWN_PIXEL_SIZE = {"value": 0, "unit": "mm"}
# Sizes within 1% draw the same scale bar (SAME_PIXEL_SIZE_TOLERANCE).
_SAME_PIXEL_SIZE_TOLERANCE = 0.01


def _app_unit(unit) -> str | None:
    """The app's spelling of a length unit ("um" -> "µm"), or None."""
    if not isinstance(unit, str):
        return None
    return _UNIT_SPELLINGS.get(unit.strip().lower().replace("\u03bc", "µ"))


def known_pixel_size(scale) -> dict | None:
    """``scale`` in the app's unit spelling when it is a real physical
    pixel size, else None (port of ``knownPixelSize``)."""
    if not isinstance(scale, dict):
        return None
    value, unit = scale.get("value"), _app_unit(scale.get("unit"))
    if (
        isinstance(value, (int, float)) and not isinstance(value, bool)
        and math.isfinite(value) and value > 0
        and unit is not None
        and scale != _PLACEHOLDER_PIXEL_SIZE
    ):
        return {"value": value, "unit": unit}
    return None


def calibrated_pixel_size(mm_x, mm_y) -> dict | None:
    """The file's calibration: the mean of the calibrated axes, or None
    (port of ``pixelSizeFromTileInfo``)."""
    axes = [
        mm for mm in (mm_x, mm_y)
        if isinstance(mm, (int, float)) and not isinstance(mm, bool)
        and math.isfinite(mm) and mm > 0
    ]
    if not axes:
        return None
    return {"value": sum(axes) / len(axes), "unit": "mm"}


def _meters(scale: dict) -> float:
    return scale["value"] * _TO_METERS[scale["unit"]]


def is_same_pixel_size(a: dict, b: dict) -> bool:
    a_m, b_m = _meters(a), _meters(b)
    return abs(a_m - b_m) <= _SAME_PIXEL_SIZE_TOLERANCE * max(a_m, b_m)


def resolve_pixel_size(
    *, view=None, calibration=None, collection=None, policy=None,
) -> dict | None:
    """The pixel size the app uses, as a ``{"value", "unit"}`` dict, or
    None when it is unknown. ``view`` and ``collection`` are stored
    ``pixelSize`` values; ``calibration`` comes from
    ``calibrated_pixel_size``; ``policy`` is the configuration's
    ``pixelSizePolicy``."""
    # A view override that is not a real size (a unit picked before a
    # value was typed, or the old 1 m placeholder) overrides nothing.
    known_view = known_pixel_size(view)
    if known_view:
        return known_view
    known_calibration = known_pixel_size(calibration)
    known_collection = known_pixel_size(collection)
    if known_collection and (
        policy == "collection" or not known_calibration
    ):
        return known_collection
    return known_calibration
