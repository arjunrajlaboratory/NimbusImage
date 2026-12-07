# NimbusImage Python API (`nimbusimage`) — Design Spec

## Overview

A unified Python API package for programmatic access to NimbusImage. Replaces the fragmented `annotation_client`, `annotation_utilities`, and `worker_client` packages with a single, clean `import nimbusimage as ni` interface. Designed for notebooks, workers, and future MCP tool integration.

## Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Scope | Full namespace (doc 17) | Cover everything in one pass |
| Package name | `nimbusimage` (aliased `ni`) | Discoverable, no PyPI collision |
| Repo location | `nimbusimage/` at repo root | First-class citizen alongside `src/`, `devops/`, `itk/` |
| HTTP layer | `girder-client` dependency | Battle-tested, already in all worker containers |
| Geometry | `shapely` as core dependency | Always available, no conditional imports |
| Implementation | Fresh (not wrapping `annotation_client`) | Existing code is small; clean slate avoids compat layers |
| Testing | Unit (mocked) + integration (docker-compose) | `@pytest.mark.integration` for live backend tests |

## Naming: Collections vs Configurations

**"Collections" and "configurations" are the same thing.** The original codebase used "configurations" but this was confusing to users, so the UI was renamed to "collections". The backend endpoint remains `/upenn_collection`. In this API:

- The `Collection` class represents a collection/configuration
- `client.list_collections()` and `client.collection(id)` access them at the top level
- `ds.collections.get()` and `ds.collections.list()` access them via a dataset
- `ds.collections.layers` is a shortcut to the default collection's layer settings (used by `get_composite`): the configuration of the caller's own view, else of any view they can read. `ds.collections.layer_contrasts` and `ds.collections.scales` give that view's contrast overrides and its scales over the configuration's (whose pixel size is the collection's, not necessarily this dataset's: use `ds.scales` / `ds.pixel_size`)
- Datasets and collections have a **many-to-many relationship** — one dataset can have multiple collections, and one collection can be shared across datasets. They are linked by `dataset_view` documents.

## Package Structure

```
nimbusimage/                          # At repo root
├── pyproject.toml
├── README.md
├── nimbusimage/
│   ├── __init__.py                   # connect(), worker_context(), dataclasses, filter helpers
│   ├── client.py                     # NimbusClient
│   ├── dataset.py                    # Dataset
│   ├── images.py                     # ImageAccessor
│   ├── annotations.py               # AnnotationAccessor
│   ├── connections.py                # ConnectionAccessor
│   ├── properties.py                 # PropertyAccessor
│   ├── projects.py                   # Project + client-level methods
│   ├── export.py                     # ExportAccessor
│   ├── history.py                    # HistoryAccessor
│   ├── sharing.py                    # SharingAccessor
│   ├── collections.py                # Collection class
│   ├── config.py                     # ConfigAccessor (links datasets to collections)
│   ├── worker.py                     # WorkerContext
│   ├── models.py                     # Dataclasses
│   ├── coordinates.py                # x/y swap, 0.5 offset logic
│   ├── filters.py                    # filter_by_tags, filter_by_location, group_by_location
│   └── _girder.py                    # Internal girder_client wrapper
└── tests/
    ├── conftest.py
    ├── test_client.py
    ├── test_dataset.py
    ├── test_images.py
    ├── test_annotations.py
    ├── test_connections.py
    ├── test_properties.py
    ├── test_projects.py
    ├── test_export.py
    ├── test_history.py
    ├── test_sharing.py
    ├── test_config.py
    ├── test_worker.py
    ├── test_coordinates.py
    ├── test_models.py
    ├── test_filters.py
    └── integration/
        ├── conftest.py
        ├── test_live_client.py
        ├── test_live_annotations.py
        ├── test_live_images.py
        ├── test_live_connections.py
        └── test_live_properties.py
```

## Dependencies

**pyproject.toml:**

```toml
[project]
name = "nimbusimage"
version = "0.1.0"
requires-python = ">=3.10"
dependencies = [
    "girder-client",
    "numpy",
    "shapely",
]

[project.optional-dependencies]
worker = ["large-image"]
dev = ["pytest", "pytest-mock"]
```

## API Design

### Connection

```python
import nimbusimage as ni

client = ni.connect("http://localhost:8080/api/v1", token="abc123")
client = ni.connect("http://localhost:8080/api/v1", username="admin", password="password")
client = ni.connect()  # reads NI_API_URL + NI_TOKEN env vars

# Custom frontend URL (default: http://localhost:5173)
client = ni.connect(..., frontend_url="https://app.nimbusimage.com")
# Or via env var: NI_FRONTEND_URL
```

`NimbusClient` wraps `girder_client.GirderClient` internally. Exposes:
- `.user_id` — str
- `.token` — str (read-only)
- `.api_url` — str (read-only)
- `.frontend_url` — str (read-only, default `http://localhost:5173`)
- `.girder` — raw GirderClient (escape hatch)
- `.list_datasets()` → `list[DatasetInfo]`
- `.count_annotations(dataset_ids, shape=None, tags=None)` → one `{datasetId, count}` or `{datasetId, error}` per distinct dataset, one `POST upenn_annotation/counts` per 100 ids
- `.dataset(id)` or `.dataset(name="...")` → `Dataset`
- `.list_projects()` → `list[ProjectInfo]`
- `.create_project(name, description="")` → `Project`
- `.project(id)` → `Project`

### Dataset

Lazy — no HTTP call until a property or accessor method is used.

```python
ds = client.dataset(dataset_id)
```

**Metadata** (fetched once from large_image tiles endpoint, cached):
- `.id`, `.name` — str
- `.num_channels`, `.num_z`, `.num_time`, `.num_xy` — int
- `.channels` — list[str]
- `.pixel_size` — PixelSize | None (as the app resolves it, see `nimbusimage/scales.py`: the view override, else the file's calibration (mean of `mm_x`/`mm_y`), else the configuration's pixel size, which overrides the file only when the configuration's `pixelSizePolicy` is `"collection"`; None when unknown)
- `.scales` — the app's scales for this dataset with that pixel size, in stored form (unknown is `{"value": 0, "unit": "mm"}`); what the MCP server passes to workers
- `.shape` — tuple[int, int] (height, width)
- `.dtype` — str
- `.mm_x`, `.mm_y`, `.magnification` — float | None
- `.frames` — list[FrameInfo]

**Accessor sub-objects** (created in `__init__`, hold reference to girder client + dataset ID):
- `ds.images` — ImageAccessor
- `ds.annotations` — AnnotationAccessor
- `ds.connections` — ConnectionAccessor
- `ds.properties` — PropertyAccessor
- `ds.config` — ConfigAccessor
- `ds.export` — ExportAccessor
- `ds.history` — HistoryAccessor
- `ds.sharing` — SharingAccessor

### ImageAccessor — `ds.images`

```python
ds.images.get(xy=0, z=0, time=0, channel=0)                    # → np.ndarray (2D, squeezed)
ds.images.get(xy=0, z=0, time=0, channel=0,
              crop=(left, top, right, bottom))                   # → np.ndarray (cropped)
ds.images.get_all_channels(xy=0, z=0, time=0)                   # → list[np.ndarray]
ds.images.get_stack(xy=0, time=0, channel=0, axis='z')          # → np.ndarray (Z, H, W)
ds.images.get_stack(xy=0, z=0, channel=0, axis='time')          # → np.ndarray (T, H, W)
ds.images.get(xy=0, z=0, time=0, channel=0, max_size=1024)     # → downsampled on the server
ds.images.get_composite(xy=0, z=0, time=0, mode='lighten')      # → np.ndarray (H, W, 3)
ds.images.get_composite(max_size=1024, crop=(l, t, r, b))       # → downsampled / cropped
ds.images.iter_frames()                                          # → Iterator[(FrameInfo, np.ndarray)]
ds.images.new_writer(copy_metadata=True)                         # → ImageWriter (requires [worker])
```

**`get_composite` dtype handling:**
- Default: matches source dataset dtype (e.g., uint16 → uint16 range)
- `dtype='float64'` → [0, 1] range
- `dtype='uint8'` → [0, 255] range
- Contrast normalization and pseudocolor math happens in float64 internally, converts at the end
- Drawn as the app draws it (`toStyle` in `src/store/images.ts`): percentile contrast is a percent of the frame histogram's min..max, the caller's per-view contrast overrides win, and layer slice settings (`constant`, `offset`, `max-merge`) are honored

**Frame index resolution:** Builds `map[channel][time][z][xy] → frame_index` lazily from tiles metadata.

**ImageWriter** (requires `large-image`):
```python
# As context manager (auto-writes + uploads on exit):
with ds.images.new_writer(copy_metadata=True) as w:
    for frame_info, img in ds.images.iter_frames():
        w.add_frame(process(img), **frame_info.to_dict())
    w.set_metadata(tool='Registration')

# Or explicit control:
writer = ds.images.new_writer(copy_metadata=True)
writer.add_frame(processed_img, xy=0, z=0, time=0, channel=0)
writer.set_metadata(tool='MyTool')
writer.write(filename='output.tiff')    # writes TIFF + uploads to dataset folder
```

### AnnotationAccessor — `ds.annotations`

```python
ds.annotations.list(shape='polygon', tags=['nucleus'], limit=0)           # → list[Annotation]
ds.annotations.get(annotation_id)                                         # → Annotation
ds.annotations.count(shape='polygon', tags=['nucleus'])                   # → int (must have all tags)
ds.annotations.summary(tags=['cell'], exclusive=False,
                       property_paths=[[prop_id, 'Area']])               # → AnnotationSummary (server-side)
ds.annotations.create(annotation)                                         # → Annotation (with id)
ds.annotations.create_many(annotation_list)                               # → list[Annotation]
ds.annotations.create_many(annotation_list,
                           connect_to={'tags': ['cell'], 'channel': 0})   # create + auto-connect
ds.annotations.update(annotation_id, updates)                             # → Annotation
ds.annotations.update_many([(id1, updates1), (id2, updates2), ...])        # → list[Annotation]
ds.annotations.delete(annotation_id)
ds.annotations.delete_many([id1, id2, ...])
```

- `list()` defaults to `limit=0` (unlimited — the server interprets 0 as no limit)
- `create_many()` with `connect_to` does bulk create then `connect_to_nearest` (two HTTP calls); returns only the created annotations (connections are a side effect)
- `update()` uses the single `PUT /upenn_annotation/{id}` endpoint, which returns no body — the method fetches the annotation after updating to return current state
- `update_many()` uses `PUT /upenn_annotation/multiple` — **known bug** ([#780](https://github.com/arjunrajlaboratory/NimbusImage/issues/780)): the bulk endpoint expects `"id"` (not `"_id"`) and `"datasetId"` per entry, and may return internal server errors. Prefer single `update()` in a loop until this is fixed.
- All methods accept/return `Annotation` dataclass instances

### ConnectionAccessor — `ds.connections`

```python
ds.connections.list(parent_id=None, child_id=None, node_id=None, limit=0)
ds.connections.get(connection_id)                                          # → Connection
ds.connections.count()                                                     # → int
ds.connections.create(parent_id, child_id, tags=[])                        # → Connection
ds.connections.create_many(connection_list)                                 # → list[Connection]
ds.connections.connect_to_nearest(annotation_ids, tags=['nucleus'], channel=0)
ds.connections.update(connection_id, updates)                              # → Connection
ds.connections.delete(connection_id)
ds.connections.delete_many([id1, id2, ...])
```

**`connect_to_nearest` wire format:** Translates `channel` to `channelId` and automatically
includes the dataset ID in the request body. The backend parameter is `annotationsIds` (note plural).

### PropertyAccessor — `ds.properties`

Handles both property definitions and property values.

```python
# Definitions
ds.properties.list()                                                       # → list[Property]
ds.properties.get(property_id)                                             # → Property
ds.properties.create(name='AI Score', shape='polygon',
                     tags=[], image='properties/none:latest')              # → Property
ds.properties.get_or_create(name='AI Score', shape='polygon')              # → Property
ds.properties.register(property_id)                                        # adds to all configs
ds.properties.delete(property_id)

# Values
ds.properties.get_values(annotation_id=None)                               # → list[dict]
ds.properties.submit_values(property_id, {ann_id: {key: val, ...}, ...})   # bulk, auto-batches at 10K
ds.properties.delete_values(property_id)
ds.properties.histogram(property_path='propId.Area', buckets=255)          # → dict
```

**`submit_values` wire format transformation:**
The user-facing `{ann_id: {key: val}}` dict is transformed internally to the backend format:
`[{"datasetId": ds_id, "annotationId": ann_id, "values": {property_id: {key: val}}}]`.
The accessor provides `dataset_id` (from its parent Dataset) and wraps values under `property_id`
automatically. Entries are chunked into batches of 10,000 to stay under MongoDB's 16MB document limit.

```python
```

### ConfigAccessor — `ds.config`

```python
ds.config.list_views()                              # → list[dict]
ds.config.get_configuration(config_id=None)         # → dict (first config if None)
ds.config.layers                                    # → list[dict] (from first config)
ds.config.property_ids                              # → list[str]
```

### ExportAccessor — `ds.export`

```python
ds.export.to_json(include_annotations=True, include_connections=True,
                  include_properties=True, include_property_values=True)    # → dict
ds.export.to_csv(property_paths, delimiter=',', undefined_value='',
                 path=None)                                                # → bytes, or writes to path
```

### HistoryAccessor — `ds.history`

```python
ds.history.list()    # → list[dict]
ds.history.undo()
ds.history.redo()
```

### SharingAccessor — `ds.sharing`

```python
ds.sharing.share(user_email_or_name, access='read')    # 'read', 'write', 'admin', 'remove'
ds.sharing.set_public(True)                             # → dict (counts updated)
ds.sharing.get_access()                                 # → dict
```

`share()` covers the dataset folder and each of its dataset views the caller can write, with that view's collection, as the web Share dialog does: `dataset_view/share` refuses a whole request (403) that names a view or collection the caller can't write, so the others are left unchanged. It raises `ValueError` without posting if the caller lacks WRITE on the dataset or can write none of its views. It sends any target as-is, the caller included; the server refuses (400, nothing changed) any change that would leave the dataset with no user at ADMIN (PR #1165), so to hand a dataset over, give the new owner `admin` first and then remove yourself. Neither `share()` looks up the caller, so data-only API keys can share.

### URLs — `ds` methods

```python
ds.info_url()                                            # → frontend URL for dataset info page
ds.view_url()                                            # → frontend URL for image viewer
ds.view_url(z=4, time=0, layer='multiple')               # → viewer at specific location
ds.configuration_url()                                   # → frontend URL for configuration page
ds.open()                                                # → opens viewer in default browser
ds.open(z=4, xy=0, time=2)                               # → opens at specific location
```

**View URL query parameters:** `xy`, `z`, `time`, `layer` ('single'/'multiple'/'unroll'), `unroll_xy`, `unroll_z`, `unroll_t`.

Frontend URL defaults to `http://localhost:5173`. Override via `NimbusClient(frontend_url=...)` or `NI_FRONTEND_URL` env var (e.g., `app.nimbusimage.com`).

### Project

Accessed from client, not dataset:

```python
project = client.create_project('My Analysis', description='...')
project = client.project(project_id)

project.id, project.name, project.status
project.add_dataset(dataset_id)
project.remove_dataset(dataset_id)
project.add_configuration(config_id)
project.remove_configuration(config_id)
project.update(name='New Name', description='Updated')
project.set_status('exported')
project.update_metadata({'custom_key': 'value'})
project.share(user_email_or_name, access='write')
project.set_public(True)
project.get_access()
project.delete()

# URLs
project.url()                   # → frontend URL for project page
project.open()                  # → opens in default browser
```

### WorkerContext

Replaces argparse boilerplate + WorkerClient + messaging utils.

```python
import nimbusimage as ni

def compute(dataset_id, api_url, token, params):
    ctx = ni.worker_context(
        dataset_id=dataset_id, api_url=api_url, token=token, params=params
    )

    ctx.dataset          # → Dataset
    ctx.interface        # → dict (parsed workerInterface values)
    ctx.tags             # → list[str] (normalized from any format)
    ctx.exclusive_tags   # → bool
    ctx.tile             # → Location
    ctx.channel          # → int
    ctx.scales           # → dict
    ctx.connect_to       # → dict | None
    ctx.params           # → dict (raw)

    ctx.progress(0.5, 'Processing', 'Frame 50/100')
    ctx.warning('No objects found')
    ctx.error('Model failed')

    # Batch iteration
    for location in ctx.batch_locations():
        img = ctx.dataset.images.get(**location.to_dict(), channel=ctx.channel)

    # High-level batch processing
    ctx.batch_process(
        process_fn=my_model,
        output_shape='polygon',
        channels=[ctx.channel],
        stack_z=False,
    )

    # Property worker helpers
    annotations = ctx.get_filtered_annotations(shape='polygon')
    ctx.submit_property_values(property_id, {
        ann.id: {'Area': compute_area(ann)} for ann in annotations
    })
```

**Interface registration:**
```python
def interface(image, api_url, token):
    ctx = ni.worker_context(api_url=api_url, token=token)
    ctx.set_interface(image, {
        'Channel': {'type': 'channel', 'required': True},
        'Diameter': {'type': 'number', 'min': 0, 'max': 200, 'default': 10},
    })
```

### Client-side filter helpers (top-level exports)

```python
ni.filter_by_tags(annotation_list, tags=['nucleus'], exclusive=False)
ni.filter_by_location(annotation_list, xy=0, z=None, time=0)       # None = any
ni.group_by_location(annotation_list)                                # → dict[(xy, z, time), list]
```

## Data Classes

### Annotation

```python
@dataclass
class Annotation:
    id: str | None                    # None before creation
    shape: str                        # 'polygon', 'point', 'line'
    tags: list[str]
    channel: int
    location: Location
    coordinates: list[dict]           # raw {'x': ..., 'y': ...}
    dataset_id: str
    color: str | None = None          # optional override color

    # Geometry (handles x/y swap internally)
    def polygon(self) -> Polygon | None
    def point(self) -> Point | None
    def centroid(self) -> tuple[float, float]

    # Image interaction (handles 0.5 offset internally)
    def get_mask(self, shape: tuple[int, int]) -> np.ndarray
    def get_pixels(self, shape: tuple[int, int]) -> tuple[np.ndarray, np.ndarray]

    # Serialization
    def to_dict(self) -> dict
    @classmethod
    def from_dict(cls, data: dict) -> 'Annotation'

    # Construction (handles coordinate conventions)
    @classmethod
    def from_polygon(cls, polygon: Polygon, ...) -> 'Annotation'
    @classmethod
    def from_point(cls, x: float, y: float, ...) -> 'Annotation'
    @classmethod
    def from_mask(cls, mask: np.ndarray, ...) -> 'Annotation'
```

### Other dataclasses

```python
@dataclass
class Location:
    xy: int = 0
    z: int = 0
    time: int = 0
    def to_dict(self) -> dict

@dataclass
class Connection:
    id: str | None
    parent_id: str
    child_id: str
    dataset_id: str
    tags: list[str] = field(default_factory=list)
    def to_dict(self) -> dict
    @classmethod
    def from_dict(cls, data: dict) -> 'Connection'

@dataclass
class Property:
    id: str | None
    name: str
    shape: str
    image: str
    tags: dict                        # {'exclusive': False, 'tags': [...]}
    worker_interface: dict
    @classmethod
    def from_dict(cls, data: dict) -> 'Property'

@dataclass
class PixelSize:
    value: float
    unit: str                         # canonical: 'm', 'mm', 'um', 'nm'
    def to(self, unit: str) -> 'PixelSize'   # accepts aliases: 'µm', 'micron', etc.
    def __float__(self) -> float
    def __mul__(self, other) -> float

@dataclass
class FrameInfo:
    index: int
    xy: int
    z: int
    time: int
    channel: int
    channel_name: str | None
    def to_dict(self) -> dict
    def to_large_image_params(self) -> dict
```

## Coordinate Conventions

All coordinate swaps and offsets are encapsulated in `coordinates.py` and `Annotation` methods. Users never think about them.

**The three systems:**
1. NimbusImage annotations: `{'x': pixel_x, 'y': pixel_y}` — x horizontal, y vertical
2. Numpy arrays: `array[row, col]` = `array[y, x]`
3. Shapely: `Point(x, y)`, `Polygon([(x1,y1), ...])`

**Annotation ↔ Shapely:**
- `Annotation.polygon()`: swaps x/y so shapely x = image column, shapely y = image row
- `Annotation.from_polygon()`: swaps back

**Annotation ↔ Numpy masks:**
- `Annotation.get_mask()`: subtracts 0.5 from coords before rasterizing (pixel center convention)
- `Annotation.from_mask()`: adds 0.5 to rasterized coords

**Round-trip invariants (tested):**
- `annotation → polygon → annotation` preserves coordinates exactly
- `annotation → mask → annotation` preserves shape within rasterization tolerance

## Testing Strategy

### Unit tests (no backend)

Mock at `girder_client.GirderClient` boundary. Key areas:

- **`test_coordinates.py`** — Every conversion path, round-trips, edge cases
- **`test_models.py`** — Serialization/deserialization round-trips for all dataclasses
- **`test_worker.py`** — Param parsing, tag normalization, batch range parsing, messaging
- **`test_filters.py`** — Tag filtering (inclusive/exclusive), location filtering, grouping
- **`test_images.py`** — Frame index resolution, squeeze, stack assembly, composite math
- **`test_client.py`** — Connection modes (token, user/pass, env vars)
- **`test_annotations.py`** — CRUD calls, bulk operations, connect_to flow
- **`test_connections.py`** — CRUD, connect_to_nearest
- **`test_properties.py`** — Definitions, values, auto-batching at 10K, get_or_create
- **`test_projects.py`** — CRUD, dataset/config management
- **`test_export.py`** — to_json, to_csv
- **`test_history.py`** — list, undo, redo
- **`test_sharing.py`** — share, set_public, get_access
- **`test_config.py`** — list_views, get_configuration, layers, property_ids

### Integration tests (`@pytest.mark.integration`)

Run against `docker compose up`:
1. `conftest.py` — connects to local Girder, creates test user + test folder
2. Full round-trip tests for annotations, connections, images, properties, client auth
3. Cleanup in fixtures

### Running

```bash
cd nimbusimage
pip install -e ".[dev]"
pytest                              # unit tests
pytest -m integration               # integration only
pytest -m "not integration"         # unit only
```

## Future Work

### Dataset Upload

Currently there is no API for uploading image files as new datasets. The upload workflow involves significant frontend logic (folder creation with dataset metadata, large image detection, multi-source configuration) that would need to be replicated or refactored into backend endpoints. This is a prerequisite for fully programmatic dataset management.

Proposed API:
```python
ds = client.upload_dataset(
    file_path="/path/to/image.tiff",
    name="My Dataset",
    folder_id=None,  # default: user's Private folder
)
```

### Snapshots

Snapshots (saved view states within a collection) are currently managed entirely by the frontend. The snapshot data lives in `collection.meta.snapshots` but creating, restoring, and managing snapshots requires replicating the frontend's view state serialization logic. This needs backend refactoring to expose snapshot operations as REST endpoints.

Proposed API:
```python
snapshots = ds.config.get_collection().snapshots    # read-only works today
ds.config.create_snapshot(name="Before analysis")   # needs backend work
ds.config.restore_snapshot(snapshot_id)              # needs backend work
```

### Batch Frame Fetch

`get_stack()`, `get_all_channels()`, and `iter_frames()` currently make one HTTP call per frame. A backend endpoint for fetching multiple frames in a single request would significantly improve performance for large datasets.

## MCP Tool Mapping

Each method maps to one MCP tool with `ni_{noun}_{verb}` naming:

```
ni_connect                     → ni.connect(...)
ni_datasets_list               → client.list_datasets()
ni_dataset_info                → dataset metadata
ni_image_get                   → ds.images.get(...)
ni_image_get_stack             → ds.images.get_stack(...)
ni_image_get_composite         → ds.images.get_composite(...)
ni_image_upload                → ds.images.new_writer(...)
ni_annotations_list            → ds.annotations.list(...)
ni_annotations_get             → ds.annotations.get(...)
ni_annotations_count           → ds.annotations.count(...)
ni_annotations_summary         → ds.annotations.summary(...)
ni_annotations_create          → ds.annotations.create_many(...)
ni_annotations_update          → ds.annotations.update(...)
ni_annotations_update_many     → ds.annotations.update_many(...)
ni_annotations_delete          → ds.annotations.delete_many(...)
ni_connections_list            → ds.connections.list(...)
ni_connections_create          → ds.connections.create_many(...)
ni_connections_connect_nearest → ds.connections.connect_to_nearest(...)
ni_connections_delete          → ds.connections.delete_many(...)
ni_properties_list             → ds.properties.list()
ni_properties_create           → ds.properties.create(...)
ni_property_values_get         → ds.properties.get_values(...)
ni_property_values_submit      → ds.properties.submit_values(...)
ni_property_values_delete      → ds.properties.delete_values(...)
ni_property_histogram          → ds.properties.histogram(...)
ni_export_json                 → ds.export.to_json(...)
ni_export_csv                  → ds.export.to_csv(...)
ni_projects_list               → client.list_projects()
ni_project_create              → client.create_project(...)
ni_project_add_dataset         → project.add_dataset(...)
ni_project_share               → project.share(...)
ni_history_undo                → ds.history.undo()
ni_history_redo                → ds.history.redo()
ni_dataset_share               → ds.sharing.share(...)
ni_dataset_set_public          → ds.sharing.set_public(...)
```

## Regression checklist

Rendering, query, and listing invariants established on PR #1390 across four review rounds. Several findings were caught only by live tests on real data (a `max_size` that upsampled, 52 configurations storing a 0 pixel size), and one was introduced by the previous round's fix (the projected path's styling, then needed for downsampled layers too). Each line names the test that holds it; change one of these behaviors and re-check its neighbors.

**Composite rendering matches the app** (`src/store/images.ts` `toStyle`, `resolveSlice`; large_image band styling)
- Percentile contrast is a percent of the frame histogram's min..max, not a quantile — *"test_percentile_is_a_percent_of_the_histogram_range"*.
- Percentile bounds round like d3's `rangeRound` — *"test_percentile_bounds_round_like_the_app"*.
- The caller's per-view `layerContrasts` override wins over the layer's contrast — *"test_view_contrast_override_wins"*.
- Absolute contrast uses raw values, including white points at or below 1 — *"test_absolute_contrast_uses_raw_values"*.
- Equal bounds scale by 1, as large_image does (a flat frame is black) — *"test_equal_contrast_bounds_scale_by_one_like_large_image"*.
- A missing histogram falls back to the image's own range — *"test_missing_histogram_falls_back_to_the_image_range"*.
- Slice settings: `offset` reads the offset slice — *"test_offset_layer_reads_the_offset_slice"*; `constant` ignores the current slice — *"test_constant_layer_ignores_the_current_slice"*; an out-of-range slice is not drawn — *"test_layer_offset_out_of_range_is_not_drawn"*; a channel absent at the current location is not drawn — *"test_max_merge_layer_without_a_current_frame_is_not_drawn"*.
- Hidden layers are not fetched or drawn — *"test_hidden_layer_excluded"*.

**Cost: requests and allocation**
- A max-merge layer is one server-side styled request, not one fetch per projected frame; its contrast comes from the current frame's histogram only — *"test_max_merge_is_one_server_side_projection"*.
- A downsampled layer is windowed by the server before its final resample, as the app's tiles are; full resolution stays exact in float — *"test_downsampled_layer_is_windowed_by_the_server_like_the_app"*.
- `max_size` and `crop` reach the region request — *"test_max_size_and_crop_reach_the_region_request"*; `get_stack`/`get_all_channels` pass `max_size` — *"test_stack_and_all_channels_pass_max_size"*.
- `max_size` never upsamples, including for a crop past the image edge — *"test_max_size_above_the_region_does_not_upsample"*, *"test_crop_past_the_image_does_not_upsample"*; negative crop edges count from the far edge — *"test_negative_crop_edges_count_from_the_far_edge"*.
- `list_datasets` is one `resource/batch` call per 5,000 datasets (the server refuses more than 10,000 ids), not a GET per dataset — *"test_list_datasets_batches_the_folder_lookup"*, *"test_list_datasets_chunks_under_the_servers_id_cap"*. It reads `user/me` only when a server sends raw folders without `_accessLevel` (older servers), once — *"test_server_provided_level_wins"*, *"test_an_old_server_with_a_data_only_key_reads_no_grants"*.
- List calls ask for every page (`limit=0`): Girder's list endpoints return 50 unless asked, which silently dropped projects, views, collections and properties (and made `get_or_create` create duplicates) — *"test_list_projects_requests_every_page"*, *"test_register_returns_collection_count"*. `get_values()` follows the server's `afterId` cursor instead, in pages — *"test_get_values_pages_through_every_value"*.
- `annotations.compute` and `properties.compute` take `worker_labels` from a caller that already listed the workers, and their role check then skips its own listing — *"test_known_labels_skip_the_worker_listing"*.
- `count_annotations` refuses a malformed id before any request (the server refuses a whole batch over one, which would drop earlier batches' rows), and counts case variants of one id once, even across batches — *"test_a_malformed_id_is_refused_before_any_request"*, *"test_case_variants_count_once_across_batches"*.

**Annotation summary** (`ds.annotations.summary`, POST `upenn_annotation/summary`)
- The request body and parsing, in the server's tag order — *"test_posts_the_summary_request_and_parses_it"*.
- `shape`/`tags` become list filters (any of, or exactly with `exclusive`); the caller's `filters` dict is not mutated — *"test_shape_and_tags_become_list_filters"*; the same filter given twice is an error — *"test_rejects_the_same_filter_twice"*.
- A bare-string `tags` or a dotted-string property path is an error, not split into characters; `exclusive` needs `tags` — *"test_rejects_misshapen_arguments"*.
- Duplicate tags are sent once (an exclusive match compares set size) — *"test_duplicate_tags_are_sent_once"*.
- `channels` is keyed by channel index (int), in the server's count order — *"test_posts_the_summary_request_and_parses_it"*.
- `shapes` and `channels` are None (not empty) on servers without the breakdown — *"test_shapes_is_none_on_servers_without_the_breakdown"*.
- Live: counts, filters, `+` in tags, and property statistics — *"test_counts_by_tag_shape_and_channel"*, *"test_filters_narrow_the_summary"*, *"test_property_statistics"*.

**Query encoding**
- Free-text tags survive `+`, `&` and spaces — *"test_special_characters_survive"*; live — *"test_tags_with_special_characters_round_trip"*.
- Property paths are encoded — *"test_histogram_encodes_the_property_path"*.

**Views, scales, and the default collection**
- The default collection is the caller's own view's configuration, falling back to any readable view — *"test_prefers_the_callers_own_view"*, *"test_falls_back_to_any_readable_view"*.
- Scales put the view over the configuration — *"test_scales_put_the_view_over_the_configuration"*.
- `pixel_size` uses a calibrated file's own size over a different collection value — *"test_file_calibration_wins_over_a_different_collection_size"* — unless the collection overrides it — *"test_collection_policy_overrides_file_calibration"*; uses the configuration for an uncalibrated file — *"test_pixel_size_prefers_configuration_scales"*; the view over the configuration — *"test_pixel_size_view_scales_override_configuration"*; is None when unknown, never an invented 1 µm — *"test_pixel_size_is_none_when_unknown"*; treats 0 / null / unknown units / the 1 m placeholder as unknown — *"test_uncalibrated_configuration_falls_back_to_the_file"*.
- Only an inaccessible or missing configuration falls back to the file; server errors propagate — *"test_unreadable_configuration_falls_back_to_the_file"*, *"test_server_errors_reading_scales_propagate"*. The caller's own view override survives that fallback, and `scales` falls back to the view's scales instead of raising — *"test_unreadable_configuration_keeps_the_view_override"*.
- A view override that is not a size (0, the 1 m placeholder) overrides nothing, and unit spellings such as `"um"` read as the app's `"µm"` — *"test_an_unknown_view_override_does_not_hide_the_calibration"*, *"test_unit_spellings_read_as_the_apps_unit"*.
- `configure()`/upload invalidation drops the cached view, configuration, and frame map — *"test_invalidation_drops_view_configuration_and_frame_map"*.
- View URLs look the view up fresh — *"test_view_url_sees_a_view_created_after_caching"*.

**Listing shape and access**
- Batched folders keep only what `GET folder/{id}` exposes (no ACL) — *"test_list_datasets_keeps_only_the_public_folder_fields"*; with the caller's `_accessLevel` computed as Girder does — *"test_access_level_follows_girder_rules"*; a server-provided level wins — *"test_server_provided_level_wins"*.
- Unreadable folders are left out — *"test_list_datasets_skips_unreadable_folders"*; anonymous clients use per-folder GETs — *"test_anonymous_list_datasets_fetches_public_folders"*.

**Sharing and project requests** (every one of these 400'd on the live server while mock tests that only asserted "post was called" passed; unit tests must pin the exact request)
- Dataset `share()` sends `datasetViewIds`, the user, and the access code — *"test_share_sends_schema_body"*; a dataset without views is an error before any POST — *"test_share_without_views_raises_before_posting"*.
- Dataset `share()` sends only views the caller can write whose collection they can also write, as the Share dialog does (the server 403s a whole request naming anything else) — *"test_share_skips_views_the_caller_cannot_write"*, *"test_share_skips_views_whose_configuration_is_read_only"*, *"test_share_skips_views_whose_configuration_is_unreadable"*; with none, or without WRITE on the dataset, it raises before posting — *"test_share_with_nothing_writable_raises_before_posting"*, *"test_share_without_write_on_the_dataset_raises_before_posting"*; live, a WRITE collaborator shares a dataset with a view and collection they can only read (the old client got a 403) — *"test_collaborator_shares_through_writable_views_only"*.
- Self-targeting is the server's call, not the client's: `share()` makes no `user/me` lookup and posts any target unchanged — *"test_share_leaves_self_targeting_to_the_server"*; so a data-only API key (whose `user/me` is null) can share — live *"test_share_with_data_only_api_key"*; a dataset's last ADMIN removing themselves is refused by the server (PR #1165) — live *"test_last_admin_cannot_remove_themselves"*.
- Project `share`/`set_public`/`add_dataset`/`add_configuration`/`set_status` send query params, not JSON bodies — *"test_share_sends_query_params"*, *"test_set_public_sends_query_params"*, *"test_add_dataset"*.
- Live: a second non-admin user can read only after sharing and loses access on remove — *"test_share_read_then_remove"*; project mutators land — *"test_project_mutators_round_trip"*.

Process rules this feature proved: check composites live against an independent server rendering of the app's own style (the oracle in the PR description), not only against mocks; and verify on real datasets that actually have the property under test (uncalibrated files, view overrides, z-stacks).
