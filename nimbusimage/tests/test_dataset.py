"""Tests for Dataset class."""

import pytest

from nimbusimage.dataset import Dataset
from nimbusimage.models import FrameInfo, PixelSize


class TestDatasetMetadata:
    def test_lazy_no_http_on_init(self, mock_gc):
        ds = Dataset(mock_gc, "folder_123")
        assert ds.id == "folder_123"
        mock_gc.get.assert_not_called()

    def test_metadata_fetched_on_first_access(
        self, mock_gc, sample_tiles_metadata,
    ):
        # Mock the folder endpoint (to find the large image item)
        mock_gc.get.side_effect = [
            # GET /folder/{id}
            {"_id": "folder_123", "name": "Test Dataset", "meta": {}},
            # GET /item?folderId={id}&limit=0
            [{"_id": "item_456", "largeImage": {"fileId": "f1"}}],
            # GET /item/{id}/tiles
            sample_tiles_metadata,
        ]

        ds = Dataset(mock_gc, "folder_123")
        assert ds.name == "Test Dataset"
        assert ds.num_channels == 2
        assert ds.num_z == 2
        assert ds.num_time == 1
        assert ds.num_xy == 1
        assert ds.channels == ["DAPI", "GFP"]
        assert ds.shape == (768, 1024)
        assert ds.dtype == "uint16"

    def test_pixel_size_falls_back_to_file_calibration(
        self, mock_gc, sample_tiles_metadata,
    ):
        """No view or configuration: the file's own mm_x."""
        mock_gc.get.side_effect = _fake_server(sample_tiles_metadata)
        ps = Dataset(mock_gc, "folder_123").pixel_size
        assert isinstance(ps, PixelSize)
        assert ps.unit == "mm"
        assert ps.value == pytest.approx(0.000219)

    def test_pixel_size_prefers_configuration_scales(
        self, mock_gc, sample_tiles_metadata,
    ):
        """Xenium-style: the calibration lives only in the configuration,
        which wins over the file, as in the app."""
        mock_gc.get.side_effect = _fake_server(
            {**sample_tiles_metadata, "mm_x": None, "mm_y": None},
            own_views=[{"_id": "v1", "configurationId": "c1"}],
            configuration_scales={
                "pixelSize": {"value": 0.2125, "unit": "µm"},
            },
        )
        ps = Dataset(mock_gc, "folder_123").pixel_size
        assert (ps.value, ps.unit) == (0.2125, "um")

    @pytest.mark.parametrize("policy", [None, "calibration"])
    def test_file_calibration_wins_over_a_different_collection_size(
        self, mock_gc, sample_tiles_metadata, policy,
    ):
        """A collection can hold images of different pixel sizes (Cat's
        0.325 and 0.65 µm ND2s): its one value must not replace a
        calibrated file's own."""
        mock_gc.get.side_effect = _fake_server(
            {**sample_tiles_metadata, "mm_x": 0.00065, "mm_y": 0.00065},
            own_views=[{"_id": "v1", "configurationId": "c1"}],
            configuration_scales={
                "pixelSize": {"value": 0.325, "unit": "µm"},
            },
            pixel_size_policy=policy,
        )
        ds = Dataset(mock_gc, "folder_123")
        assert ds.pixel_size.to("um").value == pytest.approx(0.65)
        assert ds.scales["pixelSize"] == {
            "value": pytest.approx(0.00065), "unit": "mm",
        }

    def test_collection_policy_overrides_file_calibration(
        self, mock_gc, sample_tiles_metadata,
    ):
        mock_gc.get.side_effect = _fake_server(
            {**sample_tiles_metadata, "mm_x": 0.00065, "mm_y": 0.00065},
            own_views=[{"_id": "v1", "configurationId": "c1"}],
            configuration_scales={
                "pixelSize": {"value": 0.325, "unit": "µm"},
            },
            pixel_size_policy="collection",
        )
        ds = Dataset(mock_gc, "folder_123")
        assert ds.pixel_size.to("um").value == pytest.approx(0.325)
        assert ds.scales["pixelSize"] == {"value": 0.325, "unit": "µm"}

    @pytest.mark.parametrize("override", ["view", "collection"])
    def test_pixel_size_does_not_open_the_image_when_a_setting_wins(
        self, mock_gc, sample_tiles_metadata, override,
    ):
        """A view override, or a collection set to override every image,
        decides the size whatever the file says: a missing image must not
        make pixel_size fail."""
        import girder_client

        server = _fake_server(
            sample_tiles_metadata,
            own_views=[{
                "_id": "v1", "configurationId": "c1",
                "scales": (
                    {"pixelSize": {"value": 0.5, "unit": "µm"}}
                    if override == "view" else {}
                ),
            }],
            configuration_scales={
                "pixelSize": {"value": 0.5, "unit": "µm"},
            },
            pixel_size_policy=(
                "collection" if override == "collection" else None
            ),
        )

        def get(path, parameters=None, **kwargs):
            if path == "item" or path.endswith("/tiles"):
                raise girder_client.HttpError(404, "gone", path, "GET")
            return server(path, parameters, **kwargs)

        mock_gc.get.side_effect = get
        ps = Dataset(mock_gc, "folder_123").pixel_size
        assert (ps.value, ps.unit) == (0.5, "um")

    def test_scales_report_unknown_pixel_size_as_the_app_does(
        self, mock_gc, sample_tiles_metadata,
    ):
        mock_gc.get.side_effect = _fake_server(
            {**sample_tiles_metadata, "mm_x": None, "mm_y": None},
            own_views=[{"_id": "v1", "configurationId": "c1"}],
            configuration_scales={
                "pixelSize": {"value": 1, "unit": "m"},
                "zStep": {"value": 2, "unit": "µm"},
            },
        )
        scales = Dataset(mock_gc, "folder_123").scales
        assert scales["pixelSize"] == {"value": 0, "unit": "mm"}
        assert scales["zStep"] == {"value": 2, "unit": "µm"}

    def test_pixel_size_view_scales_override_configuration(
        self, mock_gc, sample_tiles_metadata,
    ):
        mock_gc.get.side_effect = _fake_server(
            sample_tiles_metadata,
            own_views=[{
                "_id": "v1", "configurationId": "c1",
                "scales": {"pixelSize": {"value": 0.5, "unit": "µm"}},
            }],
            configuration_scales={
                "pixelSize": {"value": 0.2125, "unit": "µm"},
            },
        )
        assert Dataset(mock_gc, "folder_123").pixel_size.value == 0.5

    def test_pixel_size_is_none_when_unknown(
        self, mock_gc, sample_tiles_metadata,
    ):
        """Not a made-up 1 µm: the app's 1 m placeholder and a missing
        mm_x both mean the size is unknown."""
        mock_gc.get.side_effect = _fake_server(
            {**sample_tiles_metadata, "mm_x": None, "mm_y": None},
            own_views=[{"_id": "v1", "configurationId": "c1"}],
            configuration_scales={"pixelSize": {"value": 1, "unit": "m"}},
        )
        assert Dataset(mock_gc, "folder_123").pixel_size is None

    @pytest.mark.parametrize("stored", [
        {"value": 0, "unit": "mm"},  # getDatasetScales without mm_x
        {"value": None, "unit": "mm"},  # the same, NaN serialized as null
        {"value": 0.2, "unit": "furlong"},  # not a length unit we know
        {"value": 0.2},  # no unit
        {"value": 1, "unit": "m"},   # exampleConfigurationBase default
    ])
    def test_uncalibrated_configuration_falls_back_to_the_file(
        self, mock_gc, sample_tiles_metadata, stored,
    ):
        """What the app stores for "no calibration" is not a size; the
        file's own mm_x is used instead (live: 52 configurations hold 0)."""
        mock_gc.get.side_effect = _fake_server(
            sample_tiles_metadata,
            own_views=[{"_id": "v1", "configurationId": "c1"}],
            configuration_scales={"pixelSize": stored},
        )
        ps = Dataset(mock_gc, "folder_123").pixel_size
        assert (ps.value, ps.unit) == (pytest.approx(0.000219), "mm")

    def test_frames(self, mock_gc, sample_tiles_metadata):
        mock_gc.get.side_effect = [
            {"_id": "folder_123", "name": "Test", "meta": {}},
            [{"_id": "item_456", "largeImage": {"fileId": "f1"}}],
            sample_tiles_metadata,
        ]
        ds = Dataset(mock_gc, "folder_123")
        frames = ds.frames
        assert len(frames) == 4
        assert isinstance(frames[0], FrameInfo)
        assert frames[0].channel == 0
        assert frames[0].channel_name == "DAPI"

    def test_metadata_cached_after_first_access(
        self, mock_gc, sample_tiles_metadata,
    ):
        mock_gc.get.side_effect = [
            {"_id": "folder_123", "name": "Test", "meta": {}},
            [{"_id": "item_456", "largeImage": {"fileId": "f1"}}],
            sample_tiles_metadata,
        ]
        ds = Dataset(mock_gc, "folder_123")
        _ = ds.name
        _ = ds.num_channels
        _ = ds.shape
        # Only 3 calls total (folder, items, tiles), not re-fetched
        assert mock_gc.get.call_count == 3


class TestDatasetAccessors:
    def test_has_all_accessors(self, mock_gc):
        ds = Dataset(mock_gc, "folder_123")
        assert hasattr(ds, "images")
        assert hasattr(ds, "annotations")
        assert hasattr(ds, "connections")
        assert hasattr(ds, "properties")
        assert hasattr(ds, "collections")
        assert hasattr(ds, "export")
        assert hasattr(ds, "history")
        assert hasattr(ds, "sharing")


class TestDatasetConfigure:
    """Building a dataset from image files (POST dataset/{id}/multi_source)."""

    def _plan(self, **overrides):
        plan = {
            "config": {"channels": ["gfp"], "sources": [{"path": "a.tif"}]},
            "dimensionLabels": {"xy": None, "z": ["1"], "t": None},
            "variables": [
                {"id": 0, "name": "Filename variable 1", "source": "filename",
                 "guess": "C", "size": 2, "data": {}},
                {"id": 1, "name": "All frames per item", "source": "images",
                 "guess": "Z", "size": 1, "data": None},
            ],
            "assignments": {
                "XY": None, "T": None,
                "Z": {"source": "images", "guess": "Z",
                      "name": "All frames per item", "size": 1},
                "C": {"source": "filename", "guess": "C",
                      "name": "Filename variable 1", "size": 2},
            },
            "transcode": True,
        }
        plan.update(overrides)
        return plan

    def test_configure_posts_defaults(self, mock_gc):
        mock_gc.post.return_value = self._plan(
            itemId="item_new", jobId="job_1", validationError=None,
        )
        ds = Dataset(mock_gc, "folder_123")
        result = ds.configure()

        path, kwargs = mock_gc.post.call_args[0][0], mock_gc.post.call_args[1]
        assert path == "dataset/folder_123/multi_source"
        assert kwargs["json"] == {
            "splitRGBBands": True,
            "enableCompositing": False,
            "createView": True,
            "dryRun": False,
        }
        assert result.item_id == "item_new"
        assert result.job_id == "job_1"
        assert result.transcode is True
        assert result.is_valid

    def test_configure_omits_transcode_unless_given(self, mock_gc):
        """None must not be sent: the server picks the default (off only
        when every file is .nd2 and at most 16 tiles are composited), and a
        literal null is a 400."""
        mock_gc.post.return_value = self._plan(itemId="i", jobId=None)
        Dataset(mock_gc, "folder_123").configure()
        assert "transcode" not in mock_gc.post.call_args[1]["json"]

        mock_gc.post.return_value = self._plan(itemId="i", jobId=None)
        Dataset(mock_gc, "folder_123").configure(transcode=False)
        assert mock_gc.post.call_args[1]["json"]["transcode"] is False

    def test_dry_run_reports_validation_error(self, mock_gc):
        mock_gc.post.return_value = self._plan(
            validationError="Not all variables are assigned",
        )
        plan = Dataset(mock_gc, "folder_123").configure(dry_run=True)

        assert mock_gc.post.call_args[1]["json"]["dryRun"] is True
        assert plan.item_id is None and plan.job_id is None
        assert not plan.is_valid
        assert plan.validation_error == "Not all variables are assigned"
        # The list the caller needs in order to build the override.
        assert [v["name"] for v in plan.unassigned_variables] == [
            "Filename variable 1",
        ] or plan.unassigned_variables == []

    def test_unassigned_variables_finds_the_leftover(self, mock_gc):
        plan = self._plan(validationError="Not all variables are assigned")
        # Three variables, only two used by the assignments.
        plan["variables"].append({
            "id": 2, "name": "Metadata 1 (Z)", "source": "file",
            "guess": "Z", "size": 38, "data": {},
        })
        # Same (source, guess) as an assigned variable but a different
        # name: matching on the pair would wrongly call this one used.
        plan["variables"].append({
            "id": 3, "name": "Filename variable 2", "source": "filename",
            "guess": "C", "size": 2, "data": {},
        })
        mock_gc.post.return_value = plan
        result = Dataset(mock_gc, "f").configure(dry_run=True)
        assert [v["name"] for v in result.unassigned_variables] == [
            "Metadata 1 (Z)", "Filename variable 2",
        ]

    def test_create_view_defaults_on_and_can_be_disabled(self, mock_gc):
        """Without a view the dataset has nothing to open in the UI and is
        missing from view-based listings, so it is on by default."""
        mock_gc.post.return_value = self._plan(
            itemId="i", jobId=None, collectionId="c", viewId="v",
        )
        result = Dataset(mock_gc, "f").configure()
        assert mock_gc.post.call_args[1]["json"]["createView"] is True
        assert result.collection_id == "c"
        assert result.view_id == "v"

        mock_gc.post.return_value = self._plan(itemId="i", jobId=None)
        result = Dataset(mock_gc, "f").configure(create_view=False)
        assert mock_gc.post.call_args[1]["json"]["createView"] is False
        assert result.collection_id is None
        assert result.view_id is None

    def test_rgb_fields_survive_the_response(self, mock_gc):
        """These only ever came back on a dry run and were being dropped
        by the model, leaving no way to tell whether split_rgb_bands
        applies."""
        mock_gc.post.return_value = self._plan(
            isRGBFile=True, rgbBandCount=3, transcodeDefault=False,
        )
        plan = Dataset(mock_gc, "f").configure(dry_run=True)
        assert plan.is_rgb_file is True
        assert plan.rgb_band_count == 3
        assert plan.transcode_default is False

    def test_compositing_is_reported(self, mock_gc):
        """Asking for compositing is not the same as getting it -- it needs
        ND2 stage positions and, for a folder of files, XY assigned -- so
        a dry run reports what would happen (a real run that cannot honor
        the request fails instead) and the model has to carry it."""
        mock_gc.post.return_value = self._plan(itemId="i", compositing=True)
        assert Dataset(mock_gc, "f").configure().compositing is True

        mock_gc.post.return_value = self._plan(compositing=False)
        result = Dataset(mock_gc, "f").configure(
            dry_run=True, enable_compositing=True,
        )
        assert mock_gc.post.call_args[1]["json"]["enableCompositing"] is True
        assert result.compositing is False

    def test_compositing_check_is_carried(self, mock_gc):
        """A duplicate tile refuses compositing; the dry run says why."""
        check = {"error": "duplicate", "warning": None}
        mock_gc.post.return_value = self._plan(
            compositing=False, compositingCheck=check,
            validationError="duplicate",
        )
        plan = Dataset(mock_gc, "f").configure(
            dry_run=True, enable_compositing=True,
        )
        assert plan.compositing_check == check
        assert plan.is_valid is False

    def test_tile_folder_recipe_sends_override_and_compositing(self, mock_gc):
        """A folder of single-tile ND2 files composites only once the tile
        variable is on XY, so the override and the flag go in one body."""
        mock_gc.post.return_value = self._plan(itemId="i", compositing=True)
        assignments = {"XY": {"source": "filename", "guess": "C"},
                       "C": {"source": "file", "guess": "C"}}
        result = Dataset(mock_gc, "f").configure(
            assignments=assignments, enable_compositing=True,
        )
        body = mock_gc.post.call_args[1]["json"]
        assert body["assignments"] == assignments
        assert body["enableCompositing"] is True
        assert result.compositing is True

    def test_assignments_override_is_forwarded(self, mock_gc):
        mock_gc.post.return_value = self._plan(itemId="i", jobId=None)
        Dataset(mock_gc, "folder_123").configure(
            assignments={"XY": {"source": "filename", "guess": "C"}},
            transcode=False,
        )
        assert mock_gc.post.call_args[1]["json"]["assignments"] == {
            "XY": {"source": "filename", "guess": "C"},
        }

    def test_configure_invalidates_cached_metadata(
        self, mock_gc, sample_tiles_metadata,
    ):
        mock_gc.get.side_effect = [
            {"_id": "folder_123", "name": "Test", "meta": {}},
            [{"_id": "item_456", "largeImage": {"fileId": "f1"}}],
            sample_tiles_metadata,
        ]
        ds = Dataset(mock_gc, "folder_123")
        assert ds.num_channels == 2

        mock_gc.post.return_value = self._plan(itemId="i", jobId=None)
        ds.configure(transcode=False)
        # Reconfiguring replaces the image, so the cache must be dropped.
        assert ds._tiles is None and ds._item_id is None

    def test_dry_run_keeps_cached_metadata(
        self, mock_gc, sample_tiles_metadata,
    ):
        mock_gc.get.side_effect = [
            {"_id": "folder_123", "name": "Test", "meta": {}},
            [{"_id": "item_456", "largeImage": {"fileId": "f1"}}],
            sample_tiles_metadata,
        ]
        ds = Dataset(mock_gc, "folder_123")
        assert ds.num_channels == 2

        mock_gc.post.return_value = self._plan()
        ds.configure(dry_run=True)
        assert ds._tiles is not None


class TestDatasetUpload:
    def test_upload_single_file(self, mock_gc, tmp_path):
        path = tmp_path / "a.tif"
        path.write_bytes(b"x")
        mock_gc.uploadFileToFolder.return_value = {"itemId": "item_a"}

        ids = Dataset(mock_gc, "folder_123").upload(path)

        assert ids == ["item_a"]
        mock_gc.uploadFileToFolder.assert_called_once_with(
            "folder_123", str(path),
        )

    def test_upload_directory_is_sorted_and_skips_dotfiles(
        self, mock_gc, tmp_path,
    ):
        for name in ("b.tif", "a.tif", ".DS_Store"):
            (tmp_path / name).write_bytes(b"x")
        # Subdirectories are covered by test_upload_rejects_subdirectories.
        mock_gc.uploadFileToFolder.side_effect = [
            {"itemId": "item_a"}, {"itemId": "item_b"},
        ]

        ids = Dataset(mock_gc, "folder_123").upload(tmp_path)

        assert ids == ["item_a", "item_b"]
        uploaded = [c[0][1] for c in mock_gc.uploadFileToFolder.call_args_list]
        assert [p.rsplit("/", 1)[-1] for p in uploaded] == ["a.tif", "b.tif"]

    def test_upload_invalidates_cached_metadata(
        self, mock_gc, sample_tiles_metadata, tmp_path,
    ):
        mock_gc.get.side_effect = [
            {"_id": "folder_123", "name": "Test", "meta": {}},
            [{"_id": "item_456", "largeImage": {"fileId": "f1"}}],
            sample_tiles_metadata,
        ]
        ds = Dataset(mock_gc, "folder_123")
        assert ds.num_channels == 2

        path = tmp_path / "a.tif"
        path.write_bytes(b"x")
        mock_gc.uploadFileToFolder.return_value = {"itemId": "item_a"}
        ds.upload(path)
        assert ds._tiles is None

    def test_upload_rejects_subdirectories(self, mock_gc, tmp_path):
        """Silently skipping them made a partial upload look complete."""
        (tmp_path / "a.tif").write_bytes(b"x")
        (tmp_path / "nested").mkdir()
        (tmp_path / "nested" / "c.tif").write_bytes(b"x")

        with pytest.raises(ValueError, match="nested"):
            Dataset(mock_gc, "folder_123").upload(tmp_path)
        mock_gc.uploadFileToFolder.assert_not_called()

    def test_partial_upload_failure_removes_what_it_uploaded(
        self, mock_gc, tmp_path,
    ):
        """Leaving them behind makes a retry upload duplicates, which
        girder renames, and configure() then infers wrong dimensions."""
        for name in ("a.tif", "b.tif", "c.tif"):
            (tmp_path / name).write_bytes(b"x")
        mock_gc.uploadFileToFolder.side_effect = [
            {"itemId": "item_a"}, {"itemId": "item_b"},
            RuntimeError("network went away"),
        ]

        with pytest.raises(RuntimeError, match="network went away"):
            Dataset(mock_gc, "folder_123").upload(tmp_path)

        assert [c[0][0] for c in mock_gc.delete.call_args_list] == [
            "item/item_a", "item/item_b",
        ]

    def test_upload_reports_items_it_could_not_clean_up(
        self, mock_gc, tmp_path,
    ):
        for name in ("a.tif", "b.tif"):
            (tmp_path / name).write_bytes(b"x")
        mock_gc.uploadFileToFolder.side_effect = [
            {"itemId": "item_a"}, RuntimeError("network went away"),
        ]
        mock_gc.delete.side_effect = RuntimeError("delete failed too")

        with pytest.raises(RuntimeError, match="item_a"):
            Dataset(mock_gc, "folder_123").upload(tmp_path)

    def test_failed_upload_invalidates_cached_metadata(
        self, mock_gc, sample_tiles_metadata, tmp_path,
    ):
        mock_gc.get.side_effect = [
            {"_id": "folder_123", "name": "Test", "meta": {}},
            [{"_id": "item_456", "largeImage": {"fileId": "f1"}}],
            sample_tiles_metadata,
        ]
        ds = Dataset(mock_gc, "folder_123")
        assert ds.num_channels == 2

        (tmp_path / "a.tif").write_bytes(b"x")
        mock_gc.uploadFileToFolder.side_effect = RuntimeError("boom")
        with pytest.raises(RuntimeError):
            ds.upload(tmp_path)
        assert ds._tiles is None


class TestDatasetScalesAndCaches:
    def test_unreadable_configuration_falls_back_to_the_file(
        self, mock_gc, sample_tiles_metadata,
    ):
        import girder_client

        server = _fake_server(
            sample_tiles_metadata,
            own_views=[{"_id": "v1", "configurationId": "c1"}],
        )

        def get(path, parameters=None, **kwargs):
            if path.startswith("upenn_collection/"):
                raise girder_client.HttpError(403, "denied", path, "GET")
            return server(path, parameters, **kwargs)

        mock_gc.get.side_effect = get
        ps = Dataset(mock_gc, "folder_123").pixel_size
        assert ps.unit == "mm"

    def test_unreadable_configuration_keeps_the_view_override(
        self, mock_gc, sample_tiles_metadata,
    ):
        """The caller's own view is readable even when its configuration
        is not: its override still wins, and Dataset.scales falls back to
        the view's scales instead of raising."""
        import girder_client

        server = _fake_server(
            sample_tiles_metadata,
            own_views=[{
                "_id": "v1", "configurationId": "c1",
                "scales": {
                    "pixelSize": {"value": 0.5, "unit": "µm"},
                    "zStep": {"value": 3, "unit": "µm"},
                },
            }],
        )

        def get(path, parameters=None, **kwargs):
            if path.startswith("upenn_collection/"):
                raise girder_client.HttpError(404, "gone", path, "GET")
            return server(path, parameters, **kwargs)

        mock_gc.get.side_effect = get
        ds = Dataset(mock_gc, "folder_123")
        assert ds.pixel_size.to("um").value == pytest.approx(0.5)
        assert ds.scales == {
            "pixelSize": {"value": 0.5, "unit": "µm"},
            "zStep": {"value": 3, "unit": "µm"},
        }

    def test_server_errors_reading_scales_propagate(
        self, mock_gc, sample_tiles_metadata,
    ):
        """Only an inaccessible or missing configuration falls back to the
        file; a server error must not silently swap in other units."""
        import girder_client

        server = _fake_server(
            sample_tiles_metadata,
            own_views=[{"_id": "v1", "configurationId": "c1"}],
        )

        def get(path, parameters=None, **kwargs):
            if path.startswith("upenn_collection/"):
                raise girder_client.HttpError(500, "boom", path, "GET")
            return server(path, parameters, **kwargs)

        mock_gc.get.side_effect = get
        with pytest.raises(girder_client.HttpError):
            Dataset(mock_gc, "folder_123").pixel_size

    def test_invalidation_drops_view_configuration_and_frame_map(
        self, mock_gc, sample_tiles_metadata,
    ):
        """configure()/upload() change the dataset; the cached view,
        configuration (pixel size, layers) and frame map must not
        outlive that."""
        mock_gc.get.side_effect = _fake_server(sample_tiles_metadata)
        ds = Dataset(mock_gc, "folder_123")
        ds.pixel_size
        ds.images._ensure_frame_map()
        assert ds.collections._cache is not None

        ds._invalidate_cache()
        assert ds.collections._cache is None
        assert ds.collections._view is None
        assert ds.images._frame_map is None


class TestDatasetViewUrls:
    def test_view_url_sees_a_view_created_after_caching(
        self, mock_gc, sample_tiles_metadata,
    ):
        """Settings are cached, but the view id for URLs is looked up
        fresh: a view created later (e.g. by opening the dataset in the
        app) must be used."""
        own_views = []
        server = _fake_server(sample_tiles_metadata, own_views=own_views)
        mock_gc.get.side_effect = server
        ds = Dataset(mock_gc, "folder_123")
        assert ds.collections.layers == []  # caches "no view"

        own_views.append({"_id": "v_new", "configurationId": "c1"})
        assert ds._get_view_id() == "v_new"


def _fake_server(
    tiles, own_views=(), other_views=(), configuration_scales=None,
    pixel_size_policy=None,
):
    """A mock_gc.get side effect that answers by path, for tests that read
    both the image metadata and the caller's view/configuration."""
    def get(path, parameters=None, **kwargs):
        if path == "dataset_view":
            if (parameters or {}).get("currentUserOnly") == "true":
                return list(own_views)
            return list(own_views) + list(other_views)
        if path.startswith("upenn_collection/"):
            meta = {"scales": configuration_scales or {}}
            if pixel_size_policy is not None:
                meta["pixelSizePolicy"] = pixel_size_policy
            return {"_id": path.split("/", 1)[1], "meta": meta}
        if path.startswith("folder/"):
            return {"_id": "folder_123", "name": "Test", "meta": {}}
        if path == "item":
            return [{"_id": "item_456", "largeImage": {"fileId": "f1"}}]
        if path.endswith("/tiles"):
            return tiles
        raise AssertionError(f"unexpected GET {path}")
    return get
