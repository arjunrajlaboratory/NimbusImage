"""nimbusimage.scales mirrors resolvePixelSize in src/utils/scales.ts."""

import pytest

from nimbusimage.scales import known_pixel_size, resolve_pixel_size

CALIBRATION = {"value": 0.00065, "unit": "mm"}
COLLECTION = {"value": 0.325, "unit": "µm"}


def test_an_unknown_view_override_does_not_hide_the_calibration():
    """A unit picked before a value was typed, or the old 1 m
    placeholder, is not a size and overrides nothing."""
    for view in ({"value": 0, "unit": "µm"}, {"value": 1, "unit": "m"}):
        assert resolve_pixel_size(
            view=view, calibration=CALIBRATION, collection=COLLECTION,
        ) == CALIBRATION


def test_a_real_view_override_wins():
    view = {"value": 0.5, "unit": "µm"}
    assert resolve_pixel_size(
        view=view, calibration=CALIBRATION, collection=COLLECTION,
        policy="collection",
    ) == view


@pytest.mark.parametrize("spelling", ["um", "micron", "μm", " UM "])
def test_unit_spellings_read_as_the_apps_unit(spelling):
    assert known_pixel_size({"value": 0.65, "unit": spelling}) == {
        "value": 0.65, "unit": "µm",
    }


def test_an_unknown_unit_is_not_a_size():
    assert known_pixel_size({"value": 0.65, "unit": "furlong"}) is None
