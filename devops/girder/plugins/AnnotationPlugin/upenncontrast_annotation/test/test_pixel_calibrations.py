import io
import json

import numpy as np
import pytest
import tifffile

from pytest_girder.assertions import assertStatus, assertStatusOk

from girder.constants import AccessType
from girder.models.folder import Folder
from girder.models.item import Item
from girder.models.upload import Upload
from girder_large_image.models.image_item import ImageItem

from ..server.api.dataset import MAX_PIXEL_CALIBRATION_DATASETS

from . import girder_utilities as utilities
from . import upenn_testing_utilities as upenn_utilities
from .test_share_link import privateDatasetWithView


def _addImage(user, folder, name, micronsPerPixel=None):
    """Upload a small TIFF into ``folder``, calibrated at
    ``micronsPerPixel`` when given."""
    buffer = io.BytesIO()
    kwargs = {}
    if micronsPerPixel is not None:
        pixelsPerCm = 1e4 / micronsPerPixel
        kwargs = {
            "resolution": (pixelsPerCm, pixelsPerCm),
            "resolutionunit": "CENTIMETER",
        }
    tifffile.imwrite(
        buffer, np.zeros((32, 32), dtype=np.uint8), tile=(16, 16), **kwargs
    )
    data = buffer.getvalue()
    upload = Upload().uploadFromFile(
        io.BytesIO(data), len(data), "%s.tif" % name, "folder", folder,
        user=user, mimeType="image/tiff",
    )
    item = Item().load(upload["itemId"], user=user, level=AccessType.READ)
    if "largeImage" not in item:
        file = list(Item().childFiles(item, limit=1))[0]
        ImageItem().createImageItem(item, file, user=user, createJob=False)
    return Item().load(item["_id"], force=True)


def _dataset(user, name, micronsPerPixel=None):
    folder = utilities.createPrivateFolder(
        user, name, upenn_utilities.datasetMetadata
    )
    _addImage(user, folder, "a_image", micronsPerPixel)
    return folder


def _calibrations(server, user, datasetIds, token=None):
    return server.request(
        "/dataset/pixel_calibrations", method="POST", user=user,
        token=token, type="application/json",
        body=json.dumps({"datasetIds": datasetIds}),
    )


def _microns(calibration):
    assert calibration["unit"] == "mm"
    return calibration["value"] * 1000


@pytest.mark.usefixtures("unbindLargeImage", "unbindAnnotation")
@pytest.mark.plugin("upenncontrast_annotation")
class TestPixelCalibrations:
    def testReportsEachDatasetsOwnCalibration(
        self, server, admin, fsAssetstore
    ):
        # Cat's collection: datasets at different pixel sizes, one without
        # a calibration at all.
        coarse = _dataset(admin, "coarse", 0.65)
        fine = _dataset(admin, "fine", 0.325)
        uncalibrated = _dataset(admin, "uncalibrated")
        resp = _calibrations(server, admin, [
            str(coarse["_id"]), str(fine["_id"]), str(uncalibrated["_id"]),
        ])
        assertStatusOk(resp)
        assert _microns(resp.json[str(coarse["_id"])]) == pytest.approx(0.65)
        assert _microns(resp.json[str(fine["_id"])]) == pytest.approx(0.325)
        assert resp.json[str(uncalibrated["_id"])] is None

    def testUsesTheDatasetsSelectedLargeImage(
        self, server, admin, fsAssetstore
    ):
        folder = _dataset(admin, "two images", 0.65)
        # Sorted after "a_image", so only selection makes it the current one.
        selected = _addImage(admin, folder, "b_image", 0.325)
        resp = _calibrations(server, admin, [str(folder["_id"])])
        assert _microns(resp.json[str(folder["_id"])]) == pytest.approx(0.65)

        Folder().setMetadata(
            folder, {"selectedLargeImageId": str(selected["_id"])}
        )
        resp = _calibrations(server, admin, [str(folder["_id"])])
        assert _microns(resp.json[str(folder["_id"])]) == pytest.approx(
            0.325
        )

    def testLeavesOutDatasetsTheCallerCannotRead(
        self, server, admin, user, fsAssetstore
    ):
        private = _dataset(admin, "private", 0.65)
        own = _dataset(user, "own", 0.325)
        resp = _calibrations(
            server, user, [str(private["_id"]), str(own["_id"])],
        )
        assertStatusOk(resp)
        assert list(resp.json) == [str(own["_id"])]

    def testAnonymousCallerSeesOnlyPublicDatasets(
        self, server, admin, fsAssetstore
    ):
        # The endpoint is public so anonymous viewers of a public dataset
        # can export snapshots; it must not reveal a private one.
        private = _dataset(admin, "private", 0.65)
        public = _dataset(admin, "public", 0.325)
        Folder().setPublic(public, True, save=True)
        resp = _calibrations(
            server, None, [str(private["_id"]), str(public["_id"])],
        )
        assertStatusOk(resp)
        assert list(resp.json) == [str(public["_id"])]

    def testShareLinkBearerSeesOnlyTheSharedDataset(self, server, admin):
        # Snapshot export from a share link calls this endpoint with the
        # link's DATA_READ token: it must work, and reveal nothing else.
        shared, _, view = privateDatasetWithView(admin)
        other, _, _ = privateDatasetWithView(admin)
        link = server.request(
            "/share_link", method="POST", user=admin,
            type="application/json",
            body=json.dumps({"datasetViewId": str(view["_id"])}),
        )
        assertStatusOk(link)
        resp = _calibrations(
            server, None, [str(shared["_id"]), str(other["_id"])],
            token=link.json["token"],
        )
        assertStatusOk(resp)
        assert list(resp.json) == [str(shared["_id"])]

    def testReportsAnUnreadableFileApartFromTheOthers(
        self, server, admin, fsAssetstore, monkeypatch
    ):
        # A file large_image cannot open has an unknown pixel size, not none:
        # it must not read as uncalibrated, nor fail the other datasets.
        readable = _dataset(admin, "readable", 0.65)
        missing = _dataset(admin, "missing", 0.325)
        missingItem = list(Folder().childItems(missing))[0]
        getMetadata = ImageItem.getMetadata

        def failForMissing(self, item, **kwargs):
            if item["_id"] == missingItem["_id"]:
                raise OSError("No such file")
            return getMetadata(self, item, **kwargs)

        monkeypatch.setattr(ImageItem, "getMetadata", failForMissing)
        resp = _calibrations(
            server, admin, [str(readable["_id"]), str(missing["_id"])],
        )
        assertStatusOk(resp)
        assert _microns(resp.json[str(readable["_id"])]) == pytest.approx(
            0.65
        )
        assert "error" in resp.json[str(missing["_id"])]

    def testRejectsMalformedRequests(self, server, admin):
        assertStatus(_calibrations(server, admin, "not a list"), 400)
        assertStatus(_calibrations(server, admin, ["not an id"]), 400)
        tooMany = ["0" * 24] * (MAX_PIXEL_CALIBRATION_DATASETS + 1)
        assertStatus(_calibrations(server, admin, tooMany), 400)
