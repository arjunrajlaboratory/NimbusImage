# Which pixel size a dataset uses

A collection (configuration) stores one `scales.pixelSize`, seeded from
whichever dataset created it. But one collection can hold images with
different pixel sizes: the same objective with different binning, or tiles
stitched at different downsamples. In the bug report that prompted this
(December 2026), four ND2s in one collection were calibrated at 0.65 µm and
0.325 µm, and every dataset that did not create the collection drew a scale
bar 2× wrong, in the viewer and in exported snapshots.

## The rule

`resolvePixelSize` in `src/utils/scales.ts` (ported to
`nimbusimage/nimbusimage/scales.py`) decides, in order:

1. the view's override (`datasetView.scales.pixelSize`). A view belongs to a
   (dataset, collection) pair and is shared, not per user: creating one
   reuses any view of the pair the caller can write, and views made with a
   dataset copy its access list. So an override set in Scale settings
   reaches everyone who opens the dataset in that collection, and the UI
   says "for this image", never "just for me";
2. the file's calibration (the mean of large_image's `mm_x`/`mm_y`), unless
   the configuration's `pixelSizePolicy` is `"collection"`;
3. the configuration's pixel size.

`pixelSizePolicy` (configuration metadata, `TPixelSizePolicy`):

| Value | Meaning |
|-------|---------|
| `"calibration"` | Each file's own calibration wins; the collection value only fills in for uncalibrated files. New configurations (app and `build_default_configuration`) get this. |
| `"collection"` | The collection value overrides every file: a deliberate correction of files whose calibration is wrong. |
| absent | A configuration that predates the choice. Behaves as `"calibration"`, but a collection value that disagrees with the file is flagged, since someone may have set it on purpose. |

Sizes within 1% count as the same (`isSamePixelSize`), so a hand-typed
0.65 µm for a file calibrated at 0.6496 µm is not a conflict.

A stored size counts only when it is a real one (`knownPixelSize`): a
positive, finite value in a unit the length conversions know. Spellings
such as `"um"`, which scripts store, read as the app's `"µm"`. A view
override that is not a size (a unit picked before a value was typed, or the
old 1 m placeholder) overrides nothing, so it cannot hide a calibrated
file's scale bar.

## Conflicts and what the user sees

`store.pixelSizeResolution.conflict` is one of:

- `collectionIgnored`: legacy configuration, its value differs from the file.
- `collectionOverridesCalibration`: policy `"collection"`, value differs from the file.
- `viewOverridesCalibration`: the view's override differs from the file.

Only `collectionIgnored` is a conflict nobody decided about
(`isUnresolvedPixelSizeConflict`). When the scale bar is shown and there is
one, `ImageViewer.vue` puts a warning triangle (a GeoJS DOM widget on the
first map's UI layer) beside the bar and moves the bar left. Its tooltip is
`describePixelSizeConflict`; a click opens Scale settings. The other two
conflicts were chosen on purpose (a collection set to override every image,
a personal override), so they get no triangle; Scale settings still explain
them, in an info rather than a warning notice.

`ScaleSettings.vue` repeats the explanation and offers the choices: use
each image's calibration (sets the policy, which also silences a legacy
conflict), use the collection value for every image, use it only for this
dataset and only for me, or use the file's size. The "Collection pixel size
applies to" select sets the policy directly, and a caption under the pixel
size says where it came from.

Each pixel-size button does what it names whatever the policy, because
dropping a personal override gives the file's size under `"calibration"`
but the collection's under `"collection"`:

- "Use the file's X" and Reset from dataset (`useFileCalibration`) drop the
  override when that gives the file's size, else set an override of it.
- Use the collection's value just for me and Reset from collection
  (`useCollectionPixelSize`) drop the override when that gives the
  collection's size, else set an override of it.
- Save in collection (`saveCollectionPixelSize`) saves the value and, when
  it differs from a calibrated file's own, also sets the policy to
  `"collection"`, since otherwise nothing would use it. The button then
  reads "Save for every image". The size and the policy are written in one
  request (`updateConfigurationKeys`), so a failure or a collection switch
  cannot leave the size saved without the policy that makes it apply. The
  AI panel's `set_scale` goes through the same action. The view's override
  is dropped only after the save succeeds, and only if it is still the one
  that was saved: not one set while the save was pending, nor another
  dataset's after a switch.

A view override is shared with everyone who opens the image in that
collection, but only a user who can write the view saves it. For a
read-only viewer the change stays in their window, and the caption says so.

Collection changes (the policy, Save in collection) need write access to
the collection (`store.canEditConfiguration`, from the collection's
`_accessLevel`), not to the user's view. A failed policy save puts the old
policy back.

## Who reads it

Everything that measures in physical units must read the resolved size, never
`configuration.scales.pixelSize`:

- frontend, the open dataset: `store.scales` (scale bar, line scan,
  neighborhood dialog, worker and property jobs on it) and Snapshots' "Pixel
  size from dataset";
- frontend, other datasets of the collection: `store.resolveScalesForDatasets`
  (batch property and annotation-worker jobs, pipeline runs), or
  `store.resolveScalesForViews` when the exact view is known (multi-snapshot
  export: each snapshot records the view it was taken in, and a dataset can
  have several). `store.scales` is right for the open dataset alone;
- Python: `Dataset.pixel_size` and `Dataset.scales`. A view override, or a
  collection size under the `"collection"` policy, is returned without
  opening the image, so a missing file does not fail them;
- MCP: worker and property-compute tools pass `ds.scales`.

`resolveScalesForDatasets` keeps the store's scales for the open dataset and
reads every other dataset's file calibration in one request,
`POST /dataset/pixel_calibrations` (the current large image's tile
metadata, as `getCurrentLargeImage` picks it). It applies each dataset's
view in that collection (the one the collection's dataset list opens; with
several, one the user can write) and the collection's scales and policy with
`resolveDatasetScales`, the same function the `scales` getter uses. The open
dataset counts as open only once its view has loaded with it, since mid
navigation the store's scales mix two datasets.

Three failure cases stay apart:

- the request fails: the batch runs no dataset rather than measure with a
  size nobody checked;
- a file large_image cannot open (`OSError`, `TileGeneralError`): the
  server answers `{error}` for that dataset, not null, because its size is
  unknown rather than absent. `resolveScalesForDatasets` leaves it out and
  `requireDatasetScales` fails that dataset alone (a batch pipeline fails it
  from the batch answer, without asking the server again);
- a dataset the server leaves out (one the user cannot read) gets the
  collection's size; its job is refused anyway.

A manual scale-bar length in µm is drawn only on images of known pixel
size; in a multi-snapshot export an uncalibrated image gets the automatic px
bar instead of a px bar labeled µm.

`adoptRegistryPixelSize` (spatial tables) writes a collection pixel size
only when neither the collection nor the open file has one, and only for a
user who can edit the collection.

The collection-only editor (`ScaleSettings` with `configurationOnly`) edits
the raw collection value via `store.configurationScales`, says which images
that value reaches under the current policy, and is read-only without
collection write access.

## Regression checklist

- A calibrated file's own size wins over a different collection value — *"uses a calibrated file's own pixel size over a different collection value"*, *"draws a calibrated dataset with its file's pixel size, not the collection's"*, *"test_file_calibration_wins_over_a_different_collection_size"*.
- The collection value wins only when the policy says so — *"uses the collection value for every image when the collection overrides calibration"*, *"uses the collection's pixel size when the collection overrides calibration"*, *"test_collection_policy_overrides_file_calibration"*.
- Uncalibrated files still use the collection value — *"falls back to the collection value for an uncalibrated file, without a conflict"*.
- Legacy disagreement is flagged; an acknowledged one is not — *"flags a legacy collection value that disagrees with the file, but not an acknowledged one"*.
- Rounding is not a conflict — *"treats sizes within 1% as the same, so a rounded hand-typed size is no conflict"*.
- The warning icon appears beside the bar, moves it, opens settings, and goes away when resolved or hidden — *"shows a warning icon and moves the scale bar left when the pixel size conflicts"*, *"removes the warning icon once the conflict is resolved"*, *"shows no warning while the scale bar is hidden"*.
- Settings explain the conflict and every choice reaches the store — *"explains a collection pixel size that disagrees with the file and offers every choice"*, *"applies each choice through the store"*, *"offers to drop a personal override that disagrees with the file"*.
- Workers get the app's unknown marker, not None — *"test_scales_report_unknown_pixel_size_as_the_app_does"*.
- New backend-created configurations default to `"calibration"` — *"testShapeMatchesTheFrontendConfigurationBase"*.

**Jobs and exports over other datasets.** The open dataset's scales are wrong for every other dataset of a mixed collection; this regressed once, when batch jobs kept sending `store.scales`.

- Batch property jobs, annotation-worker batches and batch pipelines measure each dataset with its own size, from one request — *"computes each dataset with its own pixel size"*, *"runs each dataset's worker with that dataset's own pixel size"*, *"runs the pipeline once per dataset and tallies results"*, *"measures each dataset of a batch with its own pixel size"*.
- If the sizes cannot be read, no job runs — *"submits nothing when the datasets' pixel sizes cannot be read"*, *"runs no worker when the datasets' pixel sizes cannot be read"*, *"runs no dataset when the datasets' pixel sizes cannot be read"*, *"does not resolve batch scales when the calibrations cannot be read"*.
- Multi-snapshot export sizes each bar with the view its snapshot was taken in, even two views of one dataset — *"sizes each saved snapshot's scale bar with its own view's pixel size"*, *"measures each view with its own override, even two views of one dataset"*.
- The server reports each dataset's current image calibration and leaves out unreadable datasets — *"testReportsEachDatasetsOwnCalibration"*, *"testUsesTheDatasetsSelectedLargeImage"*, *"testLeavesOutDatasetsTheCallerCannotRead"*, *"testRejectsMalformedRequests"*.
- The endpoint is public, so snapshot export works for anonymous viewers and share-link bearers, but it reveals only datasets the caller can read: an anonymous caller sees only public datasets, a share-link token only its own dataset — *"testAnonymousCallerSeesOnlyPublicDatasets"*, *"testShareLinkBearerSeesOnlyTheSharedDataset"*.
- An unreadable file is unknown, not uncalibrated, and fails only its own dataset — *"testReportsAnUnreadableFileApartFromTheOthers"*, *"leaves out a dataset whose image file could not be read"*, *"fails only the dataset whose image file could not be read"*; a batch pipeline does not ask again for it — *"fails a dataset whose image file could not be read without asking again"*.
- Python's `pixel_size` does not open the image when a setting decides the size — *"test_pixel_size_does_not_open_the_image_when_a_setting_wins"*.
- Batches use the view the viewer opens, shared or not — *"measures each dataset of a batch with its own pixel size"*; mid navigation the open dataset is read again — *"reads the open dataset's calibration again while its view is still loading"*.
- A single-dataset run keeps the size of the dataset it started on across awaits — *"submits with the pixel size of the dataset it was started on"*.
- A manual µm bar is not drawn as px on an uncalibrated snapshot — *"does not label a px bar in µm on an image of unknown pixel size"*.

**Settings actions do what they say.**

- A saved collection size takes effect on a calibrated file (sets the policy), and a matching one does not change the policy — *"makes a saved collection pixel size apply to a calibrated file"*; the personal override survives a failed save — *"saves a pixel size for every image and keeps the personal one if that fails"*; the AI tool uses the same path — *"sets pixel size / z-step in the configuration"*; the size and its policy are saved in one request, whole or not at all — *"saves a collection pixel size and its policy whole or not at all"*, *"writes several keys in one request, queued behind each key's earlier save"*; an override set or opened while the save was pending survives it — *"keeps an override set or opened while the collection save was pending"*.
- "Use the file's size" and the Reset buttons reach the size they name under either policy — *"uses the file's size under a collection override by setting it for this user"*, *"resets the pixel size to what each button names"*.
- A failed policy save rolls back — *"puts the policy back when saving it fails"*.
- Collection edits need collection write access, personal ones do not — *"only lets a user with write access edit the collection"*, *"does not offer collection changes to a user who cannot edit the collection"*; the collection editor says which images its value reaches — *"tells the collection editor which images its pixel size reaches"*; a viewer who cannot write the view is told their size is not saved — *"tells a viewer who cannot edit the view that their pixel size is not saved"*.

**Warning and inputs.**

- The triangle shows only for an undecided conflict — *"warns only about a conflict nobody chose"*, *"shows no warning for a pixel size someone chose on purpose"*.
- A dataset switch while the triangle shows does not delete it twice — *"moves the warning icon to a reset map without deleting it from the exited layer"*; both scale bars recreate on the new map's UI layer without touching the exited layer — *"recreates the scale bar on the new uiLayer after a dataset switch resets the map"*, *"recreates the pixel scale bar on the new uiLayer after a dataset switch resets the map"*, *"deletes the pixel scale bar when hidden even while the physical scale bar is off"*.
- `"um"` and other spellings are sizes; an unknown view override hides nothing — *"reads a script's \"um\" as µm instead of an unconvertible unit"*, *"does not let an unknown personal override hide the file's calibration"*.
- Spatial adoption never writes over a calibrated file — *"does not adopt over a calibrated file's own pixel size"*.
