"""Each dataset's file calibration: the pixel size of its current large
image, as the frontend reads it (``datasetCalibratedPixelSize`` in
``src/store/index.ts``).

The frontend resolves which pixel size a dataset uses (``resolvePixelSize``
in ``src/utils/scales.ts``) from this, the collection's pixel size and the
user's view override. Jobs it starts over many datasets of a collection need
every dataset's calibration, and reading them one dataset at a time would
cost two requests per dataset.
"""

from girder.models.item import Item
from large_image.exceptions import TileGeneralError

from .default_configuration import pixel_size_from_tile_info


def current_large_images(folders):
    """Each folder's current large image item, keyed by folder id.

    The one the viewer opens (``getCurrentLargeImage`` in
    ``src/store/girderResources.ts``): the folder's
    ``selectedLargeImageId`` when that item is still a large image in the
    folder, else its first large image in the order items are listed (by
    name). A folder without one is left out. One query for all folders.
    """
    folderIds = [folder["_id"] for folder in folders]
    candidatesByFolder = {}
    for item in Item().find(
        {"folderId": {"$in": folderIds}, "largeImage": {"$exists": True}},
        sort=[("lowerName", 1)],
    ):
        candidatesByFolder.setdefault(item["folderId"], []).append(item)
    images = {}
    for folder in folders:
        candidates = candidatesByFolder.get(folder["_id"], [])
        selectedId = str(
            (folder.get("meta") or {}).get("selectedLargeImageId") or ""
        )
        selected = next(
            (item for item in candidates if str(item["_id"]) == selectedId),
            candidates[0] if candidates else None,
        )
        if selected is not None:
            images[folder["_id"]] = selected
    return images


class UnreadableImageError(Exception):
    """The image's tile source could not be opened, so whether it is
    calibrated is unknown."""


def file_calibration(imageItemModel, item):
    """The item's pixel size from its tile metadata (mm_x/mm_y), as
    ``{"value", "unit": "mm"}``, or None when the file is uncalibrated.
    Raises UnreadableImageError when its tile source cannot be opened
    (large_image raises OSError for a missing file): that is not the same
    as uncalibrated, and the caller must not measure it with another
    pixel size."""
    try:
        tiles = imageItemModel.getMetadata(item)
    except (TileGeneralError, OSError) as error:
        raise UnreadableImageError(str(error)) from error
    pixelSize = pixel_size_from_tile_info(
        tiles.get("mm_x"), tiles.get("mm_y"),
    )
    return pixelSize if pixelSize["value"] > 0 else None
