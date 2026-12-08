<template>
  <div class="snapshots-panel">
    <v-card v-if="store.configuration" class="snapshots-panel-card">
      <v-card-text>
        <v-row :currentArea="markCurrentArea()">
          <v-col class="title body-1"> Coordinates and size: </v-col>
        </v-row>
        <v-row v-if="store.dataset">
          <v-col>
            <v-text-field
              label="Left"
              v-model.number="bboxLeft"
              type="number"
              :max="store.dataset.width"
              density="compact"
              hide-details
            />
          </v-col>
          <v-col>
            <v-text-field
              label="Top"
              v-model.number="bboxTop"
              type="number"
              :max="store.dataset.height"
              density="compact"
              hide-details
            />
          </v-col>
          <v-col>
            <v-text-field
              label="Width"
              v-model="bboxWidth"
              type="number"
              :max="store.dataset.width"
              density="compact"
              hide-details
            />
          </v-col>
          <v-col>
            <v-text-field
              label="Height"
              v-model="bboxHeight"
              type="number"
              :max="store.dataset.height"
              density="compact"
              hide-details
            />
          </v-col>
        </v-row>
        <div class="d-flex flex-column align-start ga-2 mt-4">
          <v-btn
            variant="outlined"
            color="primary"
            size="small"
            @click="setArea('viewport')"
            :disabled="isRotated()"
          >
            Set frame to current view
          </v-btn>
          <v-btn
            variant="outlined"
            color="primary"
            size="small"
            @click="setArea('full')"
          >
            Set frame to maximum view size
          </v-btn>
          <v-dialog v-model="createDialog">
            <template v-slot:activator="{ props: activatorProps }">
              <v-btn
                variant="flat"
                color="primary"
                size="small"
                v-bind="activatorProps"
                :disabled="!isLoggedIn"
                v-description="{
                  section: 'Snapshots',
                  title: 'Save as Snapshot',
                  description: 'Bookmark a location as a Snapshot',
                }"
              >
                Save as Snapshot...
              </v-btn>
            </template>
            <v-card>
              <v-card-title> Create New Snapshot </v-card-title>
              <v-form
                ref="saveSnapshotForm"
                @input="updateFormValidation"
                @submit.prevent="saveSnapshot"
              >
                <v-card-text
                  title="Add a name, description, or tags to create a new snapshot."
                >
                  <v-row>
                    <v-col>
                      <v-text-field
                        label="Snapshot name"
                        v-model="newName"
                        density="compact"
                        hide-details
                        autofocus
                        :rules="nameRules"
                        required
                      />
                    </v-col>
                  </v-row>
                  <v-row>
                    <v-col>
                      <tag-picker v-model="newTags" />
                    </v-col>
                  </v-row>
                  <v-row>
                    <v-col>
                      <v-text-field
                        label="Snapshot description"
                        v-model="newDescription"
                        density="compact"
                        hide-details
                      />
                    </v-col>
                  </v-row>
                </v-card-text>
                <v-card-actions>
                  <v-spacer />
                  <v-btn
                    variant="flat"
                    color="primary"
                    size="small"
                    :disabled="!isSaveSnapshotValid"
                    type="submit"
                  >
                    Create Snapshot
                  </v-btn>
                </v-card-actions>
              </v-form>
            </v-card>
          </v-dialog>
        </div>
      </v-card-text>

      <v-divider />
      <v-card-title class="headline"> Snapshot list </v-card-title>
      <v-card-text>
        <v-data-table
          :items="snapshotList"
          :headers="tableHeaders"
          :items-per-page="5"
          item-key="key"
          class="accent-1 snapshots-table"
          @click:row="loadSnapshot"
          show-select
          return-object
          v-model="selectedSnapshotItems"
        >
          <!-- Search bar -->
          <template v-slot:top>
            <v-text-field
              label="Filter by name..."
              v-model="snapshotSearch"
              clearable
              hide-details
              class="ma-2"
            />
          </template>
          <!-- Datasets -->
          <template v-slot:item.datasetName="{ item }">
            <div style="max-width: 100px">
              {{ item.datasetName }}
            </div>
          </template>
          <!-- Tags -->
          <template v-slot:item.tags="{ item }">
            <v-chip
              v-for="t in item.record.tags"
              :key="'tag_' + item.name + '_' + t"
              @click.stop="snapshotSearch = t"
              size="x-small"
              >{{ t }}</v-chip
            >
          </template>
          <!-- Delete icon -->
          <template v-slot:item.delete="{ item }">
            <v-btn
              variant="text"
              icon
              size="small"
              color="error"
              @click.stop="removeSnapshot(item.name)"
            >
              <v-icon>mdi-trash-can</v-icon>
            </v-btn>
          </template>
        </v-data-table>
      </v-card-text>

      <v-divider />

      <v-card-title
        class="headline"
        v-description="{
          section: 'Snapshots',
          title: 'Download Snapshot Images',
          description: 'Download images of the snapshot',
        }"
      >
        Download Snapshot Images
      </v-card-title>
      <v-card-text>
        <fieldset :disabled="downloading" class="download-options">
          <v-row>
            <v-col cols="5">
              <v-radio-group v-model="downloadMode">
                <v-radio label="Scaled Layers" value="layers" />
                <v-radio label="Raw channels" value="channels" />
              </v-radio-group>
            </v-col>
            <v-col>
              <v-select
                v-if="downloadMode === 'layers'"
                v-model="exportLayer"
                :items="layerItems"
                item-title="text"
                item-value="value"
                label="Layer"
                density="compact"
                hide-details
              />
              <v-select
                v-if="downloadMode === 'channels'"
                v-model="exportChannel"
                :items="channelItems"
                item-title="text"
                item-value="value"
                label="Channel"
                density="compact"
                hide-details
              />
            </v-col>
          </v-row>
          <v-row>
            <v-col>
              <v-select
                v-model="format"
                :items="formatList"
                item-title="text"
                item-value="value"
                label="Format"
                density="compact"
                hide-details
              />
            </v-col>
          </v-row>
          <v-row>
            <v-col>
              <v-slider
                v-if="format === 'jpeg'"
                label="JPEG Quality"
                v-model="jpegQuality"
                min="80"
                max="95"
                step="5"
              >
                <template v-slot:append>
                  <v-text-field
                    v-model="jpegQuality"
                    class="mt-0 pt-0"
                    type="number"
                    step="5"
                    style="width: 3em"
                  />
                </template>
              </v-slider>
            </v-col>
          </v-row>
          <div class="text-body-2 mt-2">Download across</div>
          <div class="d-flex ga-4">
            <v-checkbox
              v-model="downloadAcross.xy"
              label="XY"
              density="compact"
              hide-details
            />
            <v-checkbox
              v-model="downloadAcross.time"
              label="T"
              density="compact"
              hide-details
            />
            <v-checkbox
              v-model="downloadAcross.z"
              label="Z"
              density="compact"
              hide-details
            />
          </div>
          <div class="text-caption">
            Applies to current, all, and selected snapshot image downloads.
            Checked axes export every position with the same crop; unchecked
            axes keep each snapshot's location. Multiple images download in a
            ZIP, with one TIFF per position when TIFF is selected. Scaled layers
            use individual planes on checked axes.
          </div>
          <div
            v-if="format === 'tiff' || format === 'tiled'"
            class="text-caption mt-2"
          >
            TIFF images are exported without a scalebar to preserve their
            format.
          </div>
        </fieldset>
        <v-alert
          v-if="downloadError"
          type="error"
          class="mt-2"
          density="compact"
        >
          {{ downloadError }}
        </v-alert>
      </v-card-text>
      <v-card-actions class="d-block">
        <v-row>
          <v-col>
            <div class="d-flex align-center">
              <v-checkbox
                v-model="addScalebar"
                label="Add scalebar"
                class="mt-0 shrink"
                hide-details
              />
              <span class="ml-2 text-no-wrap">{{
                prettyScalebarSettings(scalebarSettings)
              }}</span>
              <v-icon
                size="small"
                class="ml-2"
                @click.stop="scalebarSettingsDialog = true"
                >mdi-cog</v-icon
              >
            </div>
          </v-col>
        </v-row>
        <!-- Scalebar settings dialog -->
        <v-dialog v-model="scalebarSettingsDialog" max-width="600px">
          <v-card>
            <v-card-title>Snapshot Scalebar Settings</v-card-title>
            <v-card-text>
              <v-container>
                <v-row>
                  <v-col cols="6">
                    <div class="subtitle-1 mb-2">Pixel size</div>
                    <v-radio-group
                      v-model="pixelSizeMode"
                      @update:model-value="handlePixelSizeModeChange"
                    >
                      <v-radio
                        value="dataset"
                        :label="`Pixel size from dataset: ${formattedDatasetPixelSize}`"
                      />
                      <v-radio
                        value="manual"
                        label="Manually select pixel size"
                      />
                    </v-radio-group>
                    <div class="mt-2">
                      <v-text-field
                        v-model.number="manualPixelSizeLength"
                        type="number"
                        step="0.1"
                        label="Pixel size"
                        density="compact"
                        hide-details
                        class="mb-4"
                        :disabled="pixelSizeMode === 'dataset'"
                      />
                      <v-select
                        v-model="manualPixelSizeUnit"
                        :items="pixelSizeUnitItems"
                        item-title="text"
                        item-value="value"
                        label="Unit"
                        density="compact"
                        hide-details
                        :disabled="pixelSizeMode === 'dataset'"
                      />
                    </div>
                  </v-col>
                  <v-col cols="6">
                    <div class="subtitle-1 mb-2">Scalebar length</div>
                    <v-radio-group
                      v-model="scalebarMode"
                      @update:model-value="handleScalebarModeChange"
                    >
                      <v-radio
                        value="automatic"
                        :label="`Automatic scalebar length: ${formattedScalebarSettings}`"
                      />
                      <v-radio
                        value="manual"
                        label="Manually select scalebar length"
                      />
                    </v-radio-group>
                    <div class="mt-2">
                      <v-text-field
                        v-model.number="manualScalebarSettingsLength"
                        type="number"
                        step="0.1"
                        label="Scalebar length"
                        density="compact"
                        hide-details
                        class="mb-4"
                        :disabled="scalebarMode === 'automatic'"
                      />
                      <v-select
                        v-model="manualScalebarSettingsUnit"
                        :items="scalebarSettingsUnitItems"
                        item-title="text"
                        item-value="value"
                        label="Unit"
                        density="compact"
                        hide-details
                        :disabled="
                          scalebarMode === 'automatic' ||
                          pixelSize.unit === 'px'
                        "
                      />
                    </div>
                  </v-col>
                </v-row>
              </v-container>
              <span class="d-flex align-center">
                <color-picker-menu
                  v-model="snapshotScalebarColor"
                  class="mx-2"
                  style="min-width: 200px"
                />
              </span>
            </v-card-text>
            <v-card-actions>
              <v-spacer></v-spacer>
              <v-btn
                variant="text"
                size="small"
                @click="scalebarSettingsDialog = false"
                >Close</v-btn
              >
            </v-card-actions>
          </v-card>
        </v-dialog>

        <v-progress-circular v-if="downloading" indeterminate />

        <div class="mb-2">
          <v-btn
            variant="flat"
            color="primary"
            size="small"
            @click="downloadImagesForCurrentState()"
            :disabled="unroll || downloading"
          >
            Download images for current location
          </v-btn>
        </div>
        <div class="mb-2">
          <v-btn
            variant="flat"
            color="primary"
            size="small"
            @click="downloadImagesForAllSnapshots()"
            :disabled="unroll || downloading"
          >
            Download images for all Snapshots
          </v-btn>
        </div>
        <div class="mb-2">
          <v-btn
            variant="flat"
            color="primary"
            size="small"
            @click="downloadImagesForSelectedSnapshots()"
            :disabled="unroll || downloading || selectedSnapshots.length === 0"
          >
            Download images for selected Snapshots
          </v-btn>
        </div>
        <div class="mb-2">
          <v-btn
            variant="flat"
            color="primary"
            size="small"
            @click="snapshotWithAnnotations()"
            :disabled="unroll || downloading"
          >
            Download image with annotations
          </v-btn>
        </div>
        <div class="mb-2">
          <v-btn
            variant="flat"
            color="primary"
            size="small"
            @click="movieDialog = true"
            :disabled="unroll || downloading"
          >
            Download movie for current location
          </v-btn>
        </div>
        <div class="mb-2">
          <v-checkbox
            v-model="addAnnotationsToMovie"
            label="Include annotations in movie"
            class="ma-0 pa-0"
          ></v-checkbox>
        </div>
      </v-card-actions>

      <v-divider />

      <div class="d-flex pa-2">
        <v-btn
          variant="flat"
          color="primary"
          size="small"
          @click="screenshotViewport()"
        >
          Download Screenshot of Current Viewport
        </v-btn>
      </div>
    </v-card>
    <v-dialog width="min-content" v-model="layersOverwritePanel" persistent>
      <v-alert prominent type="warning" class="ma-0">
        <div>
          <v-card-title> Snapshot layers incompatibility </v-card-title>
          <v-card-text>
            The selected snapshot layers are not compatible with the current
            configuration layers. It can be because some layers have been
            removed or because layer channels have changed.
          </v-card-text>
          <v-card-actions class="d-flex justify-end">
            <v-btn
              variant="flat"
              color="error"
              size="small"
              @click="overwriteConfigurationLayers"
            >
              Overwrite configuration layers
            </v-btn>
            <v-btn
              variant="outlined"
              color="primary"
              size="small"
              @click="changeDatasetViewContrasts"
            >
              Try to apply contrasts anyway
            </v-btn>
            <v-btn
              variant="text"
              size="small"
              @click="layersOverwritePanel = false"
            >
              Do not change layers
            </v-btn>
          </v-card-actions>
        </div>
      </v-alert>
    </v-dialog>
    <movie-dialog
      v-if="store.dataset"
      v-model="movieDialog"
      :current-time="store.time"
      :dataset="store.dataset"
      @download="handleMovieDownload"
    />
  </div>
</template>
<script lang="ts">
export enum TScalebarUnit {
  NM = "nm",
  UM = "µm",
  MM = "mm",
  M = "m",
  PX = "px",
}

export enum MovieFormat {
  ZIP = "zip",
  GIF = "gif",
  WEBM = "webm",
  MP4 = "mp4",
}

export enum PixelSizeMode {
  DATASET = "dataset",
  MANUAL = "manual",
}

export enum ScalebarMode {
  AUTOMATIC = "automatic",
  MANUAL = "manual",
}
</script>

<style scoped lang="scss">
.download-options {
  border: 0;
  padding: 0;
  min-width: 0;
}

/* Let the palette's frosted-glass surface show through the snapshots panel.
   The top-level Vuetify card/table backgrounds are opaque by default, while
   dialog cards remain covered by the global overlay glass rules. */
.snapshots-panel :deep(.snapshots-panel-card),
.snapshots-panel :deep(.snapshots-panel-card > .v-card__overlay),
.snapshots-panel :deep(.snapshots-panel-card > .v-card__underlay) {
  background: transparent !important;
  background-color: transparent !important;
  box-shadow: none !important;
}

.snapshots-table,
.snapshots-table.v-table,
.snapshots-table :deep(.v-table),
.snapshots-table :deep(.v-table__wrapper),
.snapshots-table :deep(table),
.snapshots-table :deep(thead),
.snapshots-table :deep(tbody),
.snapshots-table :deep(tfoot),
.snapshots-table :deep(tr),
.snapshots-table :deep(th),
.snapshots-table :deep(td),
.snapshots-table :deep(.v-data-table-footer),
.snapshots-table :deep(.v-data-table__td) {
  background: transparent !important;
  background-color: transparent !important;
}

.snapshots-table :deep(tbody tr td) {
  border-bottom: 1px solid var(--nimbus-border, rgba(255, 255, 255, 0.06));
}
</style>

<script setup lang="ts">
import { ref, computed, watch, markRaw } from "vue";
import TagPicker from "@/components/TagPicker.vue";
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import MovieDialog from "@/components/MovieDialog.vue";
import ColorPickerMenu from "@/components/ColorPickerMenu.vue";
import store from "@/store";
import progress from "@/store/progress";
import geojs from "geojs";
import { formatDate } from "@/utils/date";
import { downloadToClient } from "@/utils/download";
import { buildSnapshotFilename } from "@/utils/snapshotFilename";
import GIF from "gif.js";
import { cloneDeep } from "lodash";
import {
  snapshotLocations,
  snapshotLayers,
  type SnapshotDimensions,
} from "@/utils/snapshotDimensions";
import {
  IDatasetLocation,
  IDatasetView,
  IDisplayLayer,
  IGeoJSAnnotation,
  IGeoJSAnnotationLayer,
  IGeoJSBounds,
  IGeoJSMap,
  ISnapshot,
  copyLayerWithoutPrivateAttributes,
  NotificationType,
  ProgressType,
  TUnitLength,
  IScaleInformation,
} from "@/store/model";
import { DeflateOptions, Zip, ZipDeflate } from "fflate";
import girderResources from "@/store/girderResources";
import {
  getChannelsDownloadUrls,
  rawRegionMaxPixels,
  getDownloadParameters,
  getLayersDownloadUrls,
  getBaseURLFromDownloadParameters,
} from "@/utils/screenshot";
import { logError } from "@/utils/log";
import { snapshotLoadRequest } from "@/commands/requests";
import { snapshotKey } from "@/utils/snapshotKey";
import { isKnownPixelSize } from "@/utils/scales";

interface ISnapshotItem {
  name: string;
  datasetName: string;
  key: string;
  record: ISnapshot;
  modified: string;
}

interface IGifOptions extends GIF.Options {
  workerOptions?: {
    willReadFrequently: boolean;
  };
}

// This interface is similar to IScaleInformation<TUnitLength>,
// but it allows for "px" as a unit.
interface IScalebarSettings {
  length: number;
  unit: TScalebarUnit;
}

// Everything needed to draw a scalebar onto a download/export canvas,
// resolved for a specific bounding box. This is computed per snapshot (and
// once for the current view) so batch downloads of snapshots with different
// bounding boxes each get a correctly sized scalebar instead of inheriting the
// current view's settings.
interface IScalebarSpec {
  // Physical length of the scalebar expressed in dataset pixels.
  lengthInDatasetPixels: number;
  // Width of the rendered bounding box in dataset pixels. The output canvas
  // spans this same horizontal extent, so it is the denominator used to convert
  // dataset pixels into canvas pixels (handles downsampled and display-scaled
  // canvases alike).
  datasetPixelWidth: number;
  // Text label drawn next to the bar, e.g. "50µm".
  label: string;
  color?: string;
  showText?: boolean;
}

interface IImageDownloadOptions {
  across: SnapshotDimensions;
  format: string;
  jpegQuality: number;
  mode: "layers" | "channels";
  channel: "all" | number;
  layer: string;
}

function imageDownloadOptions(): IImageDownloadOptions {
  return {
    across: { ...downloadAcross.value },
    format: format.value,
    jpegQuality: Number(jpegQuality.value),
    mode: downloadMode.value,
    channel: exportChannel.value,
    layer: exportLayer.value,
  };
}

// A download URL paired with the scalebar to draw onto its image (null = none).
interface IDownloadUrlItem {
  url: URL;
  scalebarSpec: IScalebarSpec | null;
}

/**
 * Get the best supported video MIME type for the current browser.
 * Prioritizes MP4 (H.264) for broad compatibility, falls back to WebM for Firefox.
 */
function getSupportedVideoMimeType(preferMp4: boolean): string | null {
  const mp4Types = [
    'video/mp4; codecs="avc1.42E01E,mp4a.40.2"', // H.264 Baseline + AAC
    "video/mp4", // Let browser choose MP4 codecs
  ];
  const webmTypes = [
    'video/webm; codecs="vp9,opus"', // WebM with VP9
    'video/webm; codecs="vp8,opus"', // Older WebM fallback
    "video/webm",
  ];

  const types = preferMp4 ? mp4Types : webmTypes;
  return types.find((type) => MediaRecorder.isTypeSupported(type)) || null;
}

/**
 * Get file extension from MIME type.
 */
function getVideoFileExtension(mimeType: string): string {
  if (mimeType.includes("mp4")) return "mp4";
  if (mimeType.includes("webm")) return "webm";
  return "video";
}

// --- Props ---

const props = defineProps<{
  snapshotVisible: boolean;
}>();

// --- Template ref ---

const saveSnapshotForm = ref<HTMLFormElement | null>(null);

// --- Data (refs) ---

const movieDialog = ref(false);
const jpegQuality = ref<number | string>(95);
const downloading = ref(false);
const createDialog = ref(false);
const newName = ref("");
const newDescription = ref("");
const newTags = ref<string[]>([]);
const isSaveSnapshotValid = ref(true);
const selectedSnapshotItems = ref<ISnapshotItem[]>([]);
const snapshotSearch = ref("");
const bboxLeft = ref(0);
const bboxTop = ref(0);
const bboxRight = ref(0);
const bboxBottom = ref(0);
const bboxLayer = ref<IGeoJSAnnotationLayer | null>(null);
const bboxAnnotation = ref<IGeoJSAnnotation | null>(null);
const scalebarAnnotation = ref<IGeoJSAnnotation | null>(null);
const downloadAcross = ref<SnapshotDimensions>({
  xy: false,
  time: false,
  z: false,
});
const downloadError = ref("");
const downloadMode = ref<"layers" | "channels">("layers");
const exportLayer = ref<string>("composite");
const exportChannel = ref<"all" | number>("all");
const format = ref("png");
const layersOverwritePanel = ref(false);
const overwrittingSnaphot = ref<ISnapshot | null>(null);
const addScalebar = ref(true);
const addScalebarText = ref(true);
const scalebarSettingsDialog = ref(false);
const snapshotScalebarColor = ref("#ffffff");
const manualScalebarSettings = ref<IScalebarSettings | null>(null);
const manualPixelSize = ref<IScalebarSettings | null>(null);
const addAnnotationsToMovie = ref(false);
const pixelSizeMode = ref<PixelSizeMode>(PixelSizeMode.DATASET);
const scalebarMode = ref<ScalebarMode>(ScalebarMode.AUTOMATIC);

const snapshotSelectionScope = computed(() =>
  [
    store.datasetView?.datasetId || store.dataset?.id || "",
    store.datasetView?.configurationId || store.configuration?.id || "",
  ].join(":"),
);
const selectedSnapshotItemsScope = ref(snapshotSelectionScope.value);

// --- Constants ---

const tableHeaders: {
  title: string;
  key: string;
  sortable: boolean;
  sort?: (a: any, b: any) => number;
  class?: string;
}[] = [
  { title: "Name", key: "name", sortable: true, class: "text-no-wrap" },
  {
    title: "Dataset",
    key: "datasetName",
    sortable: true,
    class: "text-no-wrap",
  },
  {
    title: "Timestamp",
    key: "modified",
    sortable: true,
    sort: (a: any, b: any) => Date.parse(a) - Date.parse(b),
    class: "text-no-wrap",
  },
  { title: "Tags", key: "tags", sortable: false, class: "text-no-wrap" },
  { title: "Delete", key: "delete", sortable: false },
];

// Crops above this are downsampled. 4096^2 exports a full 2048^2 frame (or
// four) at full resolution, and fits raw_region's 64 MiB cap for a single
// channel of up to 32 bits.
const maxPixels = 4096 * 4096;
// Movie frames keep the earlier limit: larger frames would go to the movie
// encoder, which this limit change was not tested against.
const maxMoviePixels = 4_000_000;

const nameRules = [(name: string) => !!name.trim() || "Name is required"];

function sanitizeSnapshotFilename(name: string | null): string {
  const sanitized = (name || "snapshot")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
    .trim();
  return sanitized || "snapshot";
}

// Download URLs whose filename buildSnapshotFilename had to shorten, so the
// download that eventually consumes them can tell the user.
const shortenedFilenameUrls = new WeakSet<URL>();
// Download URLs whose crop exceeded maxPixels and was downsampled, so the
// download that consumes them can tell the user.
const downsampledUrls = new WeakSet<URL>();
// Width of the in-image part of each URL's crop. Scalebar specs are built from
// the crop as drawn, which can run off the image edge; the bar must be sized
// against the region actually returned.
const cropWidthByUrl = new WeakMap<URL, number>();

function scalebarSpecForUrl(url: URL, spec: IScalebarSpec): IScalebarSpec {
  const cropWidth = cropWidthByUrl.get(url);
  return cropWidth === undefined
    ? spec
    : { ...spec, datasetPixelWidth: cropWidth };
}

function getUniqueZipEntryName(name: string | null, filenames: Set<string>) {
  const sanitizedName = sanitizeSnapshotFilename(name);
  const pointIdx = sanitizedName.lastIndexOf(".");
  const baseName =
    pointIdx > 0 ? sanitizedName.slice(0, pointIdx) : sanitizedName;
  const extension = pointIdx > 0 ? sanitizedName.slice(pointIdx) : "";
  let fileName = sanitizedName;
  for (let counter = 1; filenames.has(fileName); counter++) {
    fileName = `${baseName} (${counter})${extension}`;
  }
  filenames.add(fileName);
  return fileName;
}

// --- Computed properties ---

const isLoggedIn = computed(() => store.isLoggedIn);

const imageDownloadScalebar = computed(
  () =>
    addScalebar.value && format.value !== "tiff" && format.value !== "tiled",
);

const formatList = computed(() => {
  if (downloadMode.value === "layers") {
    return [
      { text: "PNG", value: "png" },
      { text: "JPEG", value: "jpeg" },
      { text: "TIFF", value: "tiff" },
      { text: "TIFF - Tiled (for huge images)", value: "tiled" },
    ];
  }
  if (downloadMode.value === "channels") {
    return [
      { text: "TIFF", value: "tiff" },
      { text: "TIFF - Tiled (for huge images)", value: "tiled" },
    ];
  }
  return [{ text: "Unknown download mode", value: "" }];
});

const bboxWidth = computed({
  get: (): number => {
    return (bboxRight.value || 0) - (bboxLeft.value || 0);
  },
  set: (value: string | number) => {
    bboxRight.value = Number(bboxLeft.value || 0) + Number(value || 0);
  },
});

const bboxHeight = computed({
  get: (): number => {
    return (bboxBottom.value || 0) - (bboxTop.value || 0);
  },
  set: (value: string | number) => {
    bboxBottom.value = Number(bboxTop.value || 0) + Number(value || 0);
  },
});

const unroll = computed(() => store.unroll);

const geoJSMaps = computed(() => store.maps.map((map) => map.map));

const firstMap = computed((): IGeoJSMap | undefined => geoJSMaps.value[0]);

const layerItems = computed(() => {
  const results: { text: string; value: string }[] = [
    { text: "Composite layers", value: "composite" },
    { text: "All layers (zip)", value: "all" },
  ];
  store.layers.forEach((layer) => {
    if (layer.visible) {
      results.push({ text: layer.name, value: layer.id });
    }
  });
  return results;
});

const channelItems = computed(() => {
  const results: { text: string; value: string | number }[] = [
    { text: "All channels", value: "all" },
  ];
  if (store.dataset) {
    store.dataset.channels.forEach((channel) => {
      results.push({
        text: store.dataset!.channelNames.get(channel) || "Channel " + channel,
        value: channel,
      });
    });
  }
  return results;
});

const manualScalebarSettingsLength = computed({
  get: (): number => manualScalebarSettings.value?.length || 1.0,
  set: (value: number) => {
    if (manualScalebarSettings.value) {
      manualScalebarSettings.value.length = value;
    }
  },
});

const manualScalebarSettingsUnit = computed({
  get: (): TScalebarUnit =>
    manualScalebarSettings.value?.unit || TScalebarUnit.PX,
  set: (value: TScalebarUnit) => {
    if (manualScalebarSettings.value) {
      manualScalebarSettings.value.unit = value;
    }
  },
});

const manualPixelSizeLength = computed({
  get: (): number => manualPixelSize.value?.length || 1.0,
  set: (value: number) => {
    if (manualPixelSize.value) {
      manualPixelSize.value.length = value;
    }
  },
});

const manualPixelSizeUnit = computed({
  get: (): TScalebarUnit => manualPixelSize.value?.unit || TScalebarUnit.PX,
  set: (value: TScalebarUnit) => {
    if (manualPixelSize.value) {
      manualPixelSize.value.unit = value;
    }
  },
});

// The pixel size the viewer uses for this dataset (its own calibration,
// the collection's or a personal override), not the collection's raw value:
// a collection can hold datasets with different pixel sizes.
function scalebarPixelSize(
  scale: IScaleInformation<TUnitLength> | undefined,
): IScalebarSettings {
  if (!isKnownPixelSize(scale)) {
    return { length: 1.0, unit: TScalebarUnit.PX };
  }
  return { length: scale.value, unit: scale.unit as TScalebarUnit };
}

const datasetPixelSize = computed(
  (): IScalebarSettings => scalebarPixelSize(store.scales.pixelSize),
);

const formattedDatasetPixelSize = computed((): string => {
  return prettyScalebarSettings(datasetPixelSize.value);
});

const formattedScalebarSettings = computed((): string => {
  return prettyScalebarSettings(scalebarSettings.value);
});

const pixelSize = computed((): IScalebarSettings => {
  if (pixelSizeMode.value === "manual" && manualPixelSize.value) {
    return manualPixelSize.value;
  }
  return datasetPixelSize.value;
});

// The current view's bounding box assembled from the bbox refs. Used wherever a
// download/screenshot/movie operates on the current view rather than a snapshot.
const currentBbox = computed(
  (): IGeoJSBounds => ({
    left: bboxLeft.value,
    top: bboxTop.value,
    right: bboxRight.value,
    bottom: bboxBottom.value,
  }),
);

const currentScalebar = computed(() =>
  computeScalebarForBbox(
    bboxRight.value - bboxLeft.value,
    pixelSize.value,
    scalebarMode.value,
    manualScalebarSettings.value,
  ),
);

const scalebarSettings = computed(
  (): IScalebarSettings => currentScalebar.value.settings,
);

const scalebarLengthInPixels = computed(
  (): number => currentScalebar.value.lengthInPixels,
);

// Spec for drawing the scalebar onto the current view's downloads (viewport
// screenshots and movies always operate on the current bounding box).
const currentScalebarSpec = computed(
  (): IScalebarSpec => buildScalebarSpec(currentBbox.value),
);

const snapshotList = computed(() => {
  const sre = new RegExp(snapshotSearch.value || "", "i");
  const results: ISnapshotItem[] = [];
  if (store.configuration && store.configuration.snapshots) {
    const snapshots = store.configuration.snapshots.slice();
    snapshots.sort(
      (a: ISnapshot, b: ISnapshot) =>
        (b.modified || b.created) - (a.modified || a.created),
    );
    snapshots.forEach((s: ISnapshot) => {
      if (
        sre.exec(s.name) ||
        sre.exec(s.description) ||
        s.tags.some((t: string) => sre.exec(t))
      ) {
        const item = {
          name: s.name,
          datasetName: "",
          key: snapshotKey(s),
          record: s,
          modified: formatDate(new Date(s.modified || s.created)),
        };
        results.push(item);

        let datasetViewPromise;
        if (store.datasetView?.id === s.datasetViewId) {
          datasetViewPromise = Promise.resolve(store.datasetView);
        } else {
          datasetViewPromise = store.api.getDatasetView(s.datasetViewId);
        }
        datasetViewPromise
          .then(({ datasetId }) =>
            girderResources.getDataset({ id: datasetId }),
          )
          .then((dataset) => {
            item.datasetName = dataset?.name || "Unknown dataset";
          });
      }
    });
  }
  return results;
});

const currentSnapshot = computed((): { [key: string]: any } | undefined => {
  if (store.configuration && store.configuration.snapshots) {
    return store.configuration.snapshots
      .slice()
      .filter((s: ISnapshot) => s.name === newName.value)[0];
  }
  return undefined;
});

const selectedSnapshots = computed((): ISnapshot[] => {
  if (selectedSnapshotItemsScope.value !== snapshotSelectionScope.value) {
    return [];
  }
  const currentSnapshotsByKey = new Map(
    (store.configuration?.snapshots || []).map((snapshot) => [
      snapshotKey(snapshot),
      snapshot,
    ]),
  );
  return selectedSnapshotItems.value
    .map((item) => currentSnapshotsByKey.get(snapshotKey(item.record)))
    .filter((snapshot): snapshot is ISnapshot => !!snapshot);
});

const pixelSizeUnitItems = computed(() => {
  return [
    { text: "Nanometers (nm)", value: TScalebarUnit.NM },
    { text: "Micrometers (µm)", value: TScalebarUnit.UM },
    { text: "Millimeters (mm)", value: TScalebarUnit.MM },
    { text: "Meters (m)", value: TScalebarUnit.M },
    { text: "Pixels (px)", value: TScalebarUnit.PX },
  ];
});

const scalebarSettingsUnitItems = computed(() => {
  if (pixelSize.value.unit === "px") {
    return [{ text: "Pixels (px)", value: TScalebarUnit.PX }];
  }
  return [
    { text: "Nanometers (nm)", value: TScalebarUnit.NM },
    { text: "Micrometers (µm)", value: TScalebarUnit.UM },
    { text: "Millimeters (mm)", value: TScalebarUnit.MM },
    { text: "Meters (m)", value: TScalebarUnit.M },
    { text: "Pixels (px)", value: TScalebarUnit.PX },
  ];
});

// --- Functions ---

function isRotated(): boolean {
  return geoJSMaps.value.some((map) => !!map.rotation());
}

function unitLengthToScalebarUnit(unit: TUnitLength): TUnitLength {
  switch (unit) {
    case "nm":
      return TScalebarUnit.NM;
    case "µm":
      return TScalebarUnit.UM;
    case "mm":
      return TScalebarUnit.MM;
    case "m":
      return TScalebarUnit.M;
  }
}

function convertLengthToMeters(length: number, unit: TUnitLength): number {
  switch (unit) {
    case TScalebarUnit.NM:
      return length * 1e-9;
    case TScalebarUnit.UM:
      return length * 1e-6;
    case TScalebarUnit.MM:
      return length * 1e-3;
    case TScalebarUnit.M:
      return length;
    default:
      return length;
  }
}

function convertMetersToLength(length: number): IScalebarSettings {
  if (length < 1e-6) {
    return { length: length * 1e9, unit: TScalebarUnit.NM };
  }
  if (length < 1e-3) {
    return { length: length * 1e6, unit: TScalebarUnit.UM };
  }
  if (length < 1) {
    return { length: length * 1e3, unit: TScalebarUnit.MM };
  }
  return { length: length, unit: TScalebarUnit.M };
}

function guessIdealScalebar(
  imageWidthPixels: number,
  distancePerPixel: number,
): number | null {
  if (imageWidthPixels <= 0 || distancePerPixel <= 0) {
    return null;
  }
  const roundToSignificant = (num: number, sigDigits: number = 10): number => {
    if (num === 0) return 0;
    const magnitude = Math.floor(Math.log10(Math.abs(num)));
    const scale = Math.pow(10, sigDigits - magnitude - 1);
    return Math.round(num * scale) / scale;
  };

  const units = [
    { unit: TScalebarUnit.NM, scale: 1e-9 },
    { unit: TScalebarUnit.UM, scale: 1e-6 },
    { unit: TScalebarUnit.MM, scale: 1e-3 },
    { unit: TScalebarUnit.M, scale: 1 },
  ];

  const preferredMultiples = [1, 2, 5, 10];

  const minPixels = imageWidthPixels * 0.05;
  const maxPx = imageWidthPixels * 0.25;
  const targetPixels = (minPixels + maxPx) / 2;

  const targetDistance = targetPixels * distancePerPixel;

  let selectedUnit = units[0];
  for (const unit of units) {
    if (targetDistance >= unit.scale / 10) {
      selectedUnit = unit;
    } else {
      break;
    }
  }

  const targetInUnits = targetDistance / selectedUnit.scale;

  const power = Math.floor(Math.log10(targetInUnits));

  let bestValue = null;
  let bestDiff = Infinity;

  for (let p = power - 1; p <= power + 1; p++) {
    for (const multiple of preferredMultiples) {
      const value = multiple * Math.pow(10, p);
      const physicalDistance = value * selectedUnit.scale;
      const pixels = physicalDistance / distancePerPixel;

      if (pixels >= minPixels * 0.8 && pixels <= maxPx * 1.2) {
        const diff = Math.abs(pixels - targetPixels);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestValue = physicalDistance;
        }
      }
    }
  }

  if (!bestValue) {
    const value = Math.pow(10, Math.floor(Math.log10(targetInUnits)));
    bestValue = value * selectedUnit.scale;
  }

  return roundToSignificant(bestValue);
}

// Ideal automatic scalebar length for a given bounding-box width and pixel
// size. Returned in the pixel-size's unit space (dataset pixels when the pixel
// size is in px, otherwise meters), matching guessIdealScalebar's convention.
function idealScalebarForBbox(
  bboxWidthInDatasetPixels: number,
  pixelSize: IScalebarSettings,
): number | null {
  const distancePerPixel =
    pixelSize.unit === TScalebarUnit.PX
      ? pixelSize.length
      : convertLengthToMeters(pixelSize.length, pixelSize.unit);
  return guessIdealScalebar(bboxWidthInDatasetPixels, distancePerPixel);
}

// Single source of truth for resolving a scalebar (display settings + length in
// dataset pixels) from a bounding-box width, pixel size, and the chosen mode.
// Used both for the current view's reactive computeds and for per-snapshot
// batch downloads.
function computeScalebarForBbox(
  bboxWidthInDatasetPixels: number,
  pixelSize: IScalebarSettings,
  mode: ScalebarMode,
  manualSettings: IScalebarSettings | null,
): { settings: IScalebarSettings; lengthInPixels: number } {
  let settings: IScalebarSettings;
  // A manual length in µm cannot be drawn on an image of unknown pixel size
  // (a multi-snapshot download can mix calibrated and uncalibrated
  // datasets): that image gets the automatic bar in px instead of a px bar
  // labeled µm.
  const manualApplies =
    mode === ScalebarMode.MANUAL &&
    manualSettings &&
    (manualSettings.unit === TScalebarUnit.PX ||
      pixelSize.unit !== TScalebarUnit.PX);
  if (manualApplies) {
    settings = manualSettings;
  } else {
    const ideal = idealScalebarForBbox(bboxWidthInDatasetPixels, pixelSize);
    if (!ideal) {
      settings = { length: 1.0, unit: TScalebarUnit.PX };
    } else if (pixelSize.unit === TScalebarUnit.PX) {
      settings = { length: ideal, unit: TScalebarUnit.PX };
    } else {
      settings = convertMetersToLength(ideal);
    }
  }

  let lengthInPixels: number;
  if (
    settings.unit === TScalebarUnit.PX ||
    pixelSize.unit === TScalebarUnit.PX
  ) {
    lengthInPixels = settings.length;
  } else {
    const pixelLengthInMeters = convertLengthToMeters(
      pixelSize.length,
      pixelSize.unit,
    );
    const scalebarLengthInMeters = convertLengthToMeters(
      settings.length,
      settings.unit,
    );
    lengthInPixels = scalebarLengthInMeters / pixelLengthInMeters;
  }

  return { settings, lengthInPixels };
}

// Build the spec needed to draw a scalebar for a specific bounding box, using
// the currently selected pixel size and scalebar mode (those are global UI
// choices that apply to the whole download operation).
// The scale bar settings a download uses, read once when it starts so that
// edits during a long download do not change its later images.
function scalebarSpecInputs() {
  return {
    mode: scalebarMode.value,
    manualSettings: manualScalebarSettings.value
      ? { ...manualScalebarSettings.value }
      : null,
    color: snapshotScalebarColor.value,
    showText: addScalebarText.value,
  };
}

function buildScalebarSpec(
  bbox: IGeoJSBounds,
  datasetPixel: IScalebarSettings = pixelSize.value,
  inputs = scalebarSpecInputs(),
): IScalebarSpec {
  const datasetPixelWidth = bbox.right - bbox.left;
  const { settings, lengthInPixels } = computeScalebarForBbox(
    datasetPixelWidth,
    datasetPixel,
    inputs.mode,
    inputs.manualSettings,
  );
  return {
    lengthInDatasetPixels: lengthInPixels,
    datasetPixelWidth,
    label: `${settings.length}${settings.unit}`,
    color: inputs.color,
    showText: inputs.showText,
  };
}

function prettyScalebarSettings(settings: IScalebarSettings): string {
  if (settings.unit === TScalebarUnit.PX) {
    return `${settings.length} px`;
  }
  const length = convertLengthToMeters(settings.length, settings.unit);
  const printSettings = convertMetersToLength(length);
  return `${printSettings.length.toFixed(1)} ${printSettings.unit}`;
}

function handlePixelSizeModeChange() {
  if (pixelSizeMode.value === "manual") {
    manualPixelSize.value = datasetPixelSize.value;
  }
}

function handleScalebarModeChange() {
  if (scalebarMode.value === "manual") {
    manualScalebarSettings.value = scalebarSettings.value;
  }
}

function setBoundingBox(
  left: number,
  top: number,
  right: number,
  bottom: number,
) {
  // Hiding the box calls this too, and the box is hidden when the panel
  // closes at logout, after the dataset is gone. A throw here lands in the
  // app's render and leaves the viewer on screen.
  const dataset = store.dataset;
  if (!dataset) {
    return;
  }
  const w = dataset.width;
  const h = dataset.height;
  bboxLeft.value = Math.min(w - 1, Math.max(0, Math.round(left)));
  bboxRight.value = Math.max(
    bboxLeft.value + 1,
    Math.min(w, Math.round(right)),
  );
  bboxTop.value = Math.min(h - 1, Math.max(0, Math.round(top)));
  bboxBottom.value = Math.max(
    bboxTop.value + 1,
    Math.min(h, Math.round(bottom)),
  );
}

function showSnapshot(show: boolean) {
  const map = firstMap.value;
  if (!map) {
    return;
  }
  if (bboxHeight.value <= 0 && bboxWidth.value <= 0) {
    const topLeft = map.displayToGcs({ x: 0, y: 0 });
    const bottomRight = map.displayToGcs({
      x: map.size().width,
      y: map.size().height,
    });
    const insetX = (bottomRight.x - topLeft.x) / 3;
    const insetY = (bottomRight.y - topLeft.y) / 3;
    bboxLeft.value = topLeft.x + insetX;
    bboxTop.value = topLeft.y + insetY;
    bboxRight.value = bottomRight.x - insetX;
    bboxBottom.value = bottomRight.y - insetY;
  }
  if (show && map) {
    const bounds = map.bounds();
    const screenBounds = map.gcsToDisplay([
      { x: bounds.left, y: bounds.top },
      { x: bounds.right, y: bounds.bottom },
    ]);
    const insetX = (screenBounds[1].x - screenBounds[0].x) / 3;
    const insetY = (screenBounds[1].y - screenBounds[0].y) / 3;
    const innerBounds = map.displayToGcs([
      { x: screenBounds[0].x + insetX, y: screenBounds[0].y + insetY },
      { x: screenBounds[1].x - insetX, y: screenBounds[1].y - insetY },
    ]);
    setBoundingBox(
      innerBounds[0].x,
      innerBounds[0].y,
      innerBounds[1].x,
      innerBounds[1].y,
    );

    if (!bboxLayer.value) {
      bboxLayer.value = markRaw(
        map.createLayer("annotation", {
          autoshareRenderer: false,
          showLabels: false,
        }),
      );

      bboxAnnotation.value = markRaw(
        geojs.annotation.rectangleAnnotation({
          layer: bboxLayer.value,
          corners: [
            { x: bboxLeft.value, y: bboxTop.value },
            { x: bboxRight.value, y: bboxTop.value },
            { x: bboxRight.value, y: bboxBottom.value },
            { x: bboxLeft.value, y: bboxBottom.value },
          ],
          editHandleStyle: {
            strokeColor: { r: 1, g: 0, b: 0 },
            handles: { rotate: false },
          },
          editStyle: {
            fillOpacity: 0,
            strokeColor: { r: 1, g: 0, b: 0 },
            strokeWidth: 2,
          },
          style: {
            fillOpacity: 0,
            strokeColor: { r: 1, g: 0, b: 0 },
            strokeWidth: 2,
          },
        }) as IGeoJSAnnotation,
      );

      scalebarAnnotation.value = markRaw(
        geojs.annotation.lineAnnotation({
          vertices: scalebarVertices(bboxRight.value, bboxBottom.value),
          layer: bboxLayer.value,
          style: {
            strokeColor: snapshotScalebarColor.value,
            strokeWidth: 3,
            strokeOpacity: 1,
          },
        }),
      );

      bboxLayer.value.addAnnotation(bboxAnnotation.value);
      bboxLayer.value.addAnnotation(scalebarAnnotation.value);
      map.draw();
    }
  } else {
    if (bboxLayer.value) {
      doneBoundingBox(true);
      map.deleteLayer(bboxLayer.value);
      bboxLayer.value = null;
      bboxAnnotation.value = null;
      scalebarAnnotation.value = null;
      map.draw();
    }
  }
}

function markCurrentArea() {
  const dataset = store.dataset;
  if (!dataset) {
    return;
  }
  const w = dataset.width;
  const h = dataset.height;
  let coordinates = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
  coordinates = [
    { x: bboxLeft.value, y: bboxTop.value },
    { x: bboxRight.value, y: bboxTop.value },
    { x: bboxRight.value, y: bboxBottom.value },
    { x: bboxLeft.value, y: bboxBottom.value },
  ];
  const map = firstMap.value;
  if (
    bboxLayer.value &&
    bboxAnnotation.value &&
    scalebarAnnotation.value &&
    map
  ) {
    bboxLayer.value.visible(true);
    coordinates = geojs.transform.transformCoordinates(
      map.ingcs(),
      map.gcs(),
      coordinates,
    );
    bboxAnnotation.value.options("corners", coordinates);
    if (bboxLayer.value.currentAnnotation) {
      bboxLayer.value.currentAnnotation.options("corners", coordinates);
    }

    scalebarAnnotation.value.options({
      vertices: scalebarVertices(coordinates[2].x, coordinates[2].y),
    });

    bboxLayer.value.draw();
  }
  return w * h;
}

function scalebarVertices(rightEdge: number, bottomEdge: number) {
  return [
    { x: rightEdge - 10, y: bottomEdge + 10 },
    {
      x: rightEdge - 10 - scalebarLengthInPixels.value,
      y: bottomEdge + 10,
    },
  ];
}

function setArea(mode: string) {
  const map = firstMap.value;
  if (!map) {
    return;
  }
  if (mode === "full" && store.dataset) {
    setBoundingBox(0, 0, store.dataset.width, store.dataset.height);
  } else if (mode === "viewport" && map && store.dataset) {
    const bounds = map.bounds();
    setBoundingBox(bounds.left, bounds.top, bounds.right, bounds.bottom);
  }
  markCurrentArea();
}

function drawBoundingBox() {
  if (bboxLayer.value && bboxAnnotation.value) {
    bboxLayer.value.mode(null);
    bboxLayer.value.mode(bboxLayer.value.modes.edit, bboxAnnotation.value);
    bboxLayer.value.draw();
  }
  const map = firstMap.value;
  if (!map) {
    return;
  }
  map.geoOff(geojs.event.annotation.mode, doneBoundingBox);
  map.geoOff(geojs.event.annotation.coordinates, boundingBoxCoordinates);
  map.geoOn(geojs.event.annotation.mode, doneBoundingBox);
  map.geoOn(geojs.event.annotation.coordinates, boundingBoxCoordinates);
  markCurrentArea();
}

function boundingBoxCoordinates(event: { [key: string]: any }) {
  const coord = event.annotation!.coordinates();
  if (event.annotation === bboxAnnotation.value && coord.length === 4) {
    setBoundingBox(
      Math.min(coord[0].x, coord[2].x),
      Math.min(coord[0].y, coord[2].y),
      Math.max(coord[0].x, coord[2].x),
      Math.max(coord[0].y, coord[2].y),
    );
  }
}

function doneBoundingBox(allDone: boolean) {
  const map = firstMap.value;
  if (!map) {
    return;
  }
  map.geoOff(geojs.event.annotation.mode, doneBoundingBox);
  map.geoOff(geojs.event.annotation.coordinates, boundingBoxCoordinates);
  const coord = bboxAnnotation.value?.coordinates();
  if (coord && coord.length === 4) {
    setBoundingBox(
      Math.min(coord[0].x, coord[2].x),
      Math.min(coord[0].y, coord[2].y),
      Math.max(coord[0].x, coord[2].x),
      Math.max(coord[0].y, coord[2].y),
    );
  }
  if (bboxLayer.value) {
    if (bboxLayer.value.map().interactor()) {
      bboxLayer.value.mode(null);
    }
    bboxLayer.value.draw();
  }
  if (allDone !== true) {
    drawBoundingBox();
  }
}

function areCurrentLayersCompatible(snapshot: ISnapshot) {
  const currentLayers = store.layers;
  return snapshot.layers.every((snapshotLayer) => {
    const storeLayer = currentLayers.find(
      (layer) => layer.id === snapshotLayer.id,
    );
    return !!storeLayer && storeLayer.channel === snapshotLayer.channel;
  });
}

function openConfigurationLayersOverwritePanel(snapshot: ISnapshot) {
  layersOverwritePanel.value = true;
  overwrittingSnaphot.value = snapshot;
}

function changeDatasetViewContrasts() {
  if (overwrittingSnaphot.value) {
    store.loadSnapshotLayers(overwrittingSnaphot.value);
    overwrittingSnaphot.value = null;
  }
  layersOverwritePanel.value = false;
}

function overwriteConfigurationLayers() {
  const layers = overwrittingSnaphot.value?.layers;
  if (layers) {
    store.setConfigurationLayers(layers);
    overwrittingSnaphot.value = null;
    store.resetDatasetViewContrasts();
  }
  layersOverwritePanel.value = false;
}

async function loadSnapshot(_event: Event, { item }: { item: ISnapshotItem }) {
  await applySnapshot(item.record);
}

// Restore a snapshot's view: dataset view, layers, location and viewport.
// Called for a row click and for a command-palette request.
async function applySnapshot(snapshot: ISnapshot) {
  if (
    snapshot.datasetViewId &&
    snapshot.datasetViewId !== store.datasetView?.id
  ) {
    await store.setDatasetViewId({ id: snapshot.datasetViewId });
    // Another navigation overtook this one (or the view or its dataset or
    // configuration failed to load): the snapshot's layers and location
    // belong to its own view, and are checked against its own dataset.
    const view = store.datasetView;
    if (
      view?.id !== snapshot.datasetViewId ||
      store.dataset?.id !== view.datasetId ||
      store.configuration?.id !== view.configurationId
    ) {
      return;
    }
  }
  if (areCurrentLayersCompatible(snapshot)) {
    await store.loadSnapshotLayers(snapshot);
  } else {
    openConfigurationLayersOverwritePanel(snapshot);
  }
  newName.value = snapshot.name || "";
  newDescription.value = snapshot.description || "";
  newTags.value = (snapshot.tags || []).slice();
  bboxLeft.value = snapshot.screenshot!.bbox!.left;
  bboxTop.value = snapshot.screenshot!.bbox!.top;
  bboxRight.value = snapshot.screenshot!.bbox!.right;
  bboxBottom.value = snapshot.screenshot!.bbox!.bottom;

  await Promise.all([
    store.setXY(snapshot.xy),
    store.setZ(snapshot.z),
    store.setTime(snapshot.time),

    store.setUnrollXY(snapshot.unrollXY),
    store.setUnrollZ(snapshot.unrollZ),
    store.setUnrollT(snapshot.unrollT),

    store.setConfigurationLayers(snapshot.layers),
    store.setLayerMode(snapshot.layerMode),
  ]);

  const map = firstMap.value;
  if (!map) {
    return;
  }
  map.bounds({
    left: Math.min(
      snapshot.viewport.tl.x,
      snapshot.viewport.tr.x,
      snapshot.viewport.bl.x,
      snapshot.viewport.tr.x,
    ),
    right: Math.max(
      snapshot.viewport.tl.x,
      snapshot.viewport.tr.x,
      snapshot.viewport.bl.x,
      snapshot.viewport.tr.x,
    ),
    top: Math.min(
      snapshot.viewport.tl.y,
      snapshot.viewport.tr.y,
      snapshot.viewport.bl.y,
      snapshot.viewport.tr.y,
    ),
    bottom: Math.max(
      snapshot.viewport.tl.y,
      snapshot.viewport.tr.y,
      snapshot.viewport.bl.y,
      snapshot.viewport.tr.y,
    ),
  });
  map.rotation(snapshot.rotation || 0);
  markCurrentArea();
}

function updateFormValidation() {
  const formElem = saveSnapshotForm.value;
  if (formElem) {
    isSaveSnapshotValid.value = formElem.validate();
  }
}

function resetFormValidation() {
  const formElem = saveSnapshotForm.value;
  if (formElem) {
    formElem.resetValidation();
  }
}

function saveSnapshot(): void {
  updateFormValidation();
  const map = firstMap.value;
  const datasetView = store.datasetView;
  if (!isSaveSnapshotValid.value || !map || !datasetView) {
    return;
  }
  const snapshot: ISnapshot = {
    name: newName.value.trim(),
    description: newDescription.value.trim(),
    tags: newTags.value.slice(),
    created: currentSnapshot.value ? currentSnapshot.value.created : Date.now(),
    datasetViewId: datasetView.id,
    modified: Date.now(),
    viewport: {
      tl: map.displayToGcs({ x: 0, y: 0 }),
      tr: map.displayToGcs({ x: map.size().width, y: 0 }),
      bl: map.displayToGcs({ x: 0, y: map.size().height }),
      br: map.displayToGcs({ x: map.size().width, y: map.size().height }),
    },
    rotation: map.rotation(),
    unrollXY: store.unrollXY,
    unrollZ: store.unrollZ,
    unrollT: store.unrollT,
    xy: store.xy,
    z: store.z,
    time: store.time,
    layerMode: store.layerMode,
    layers: store.layers.map(copyLayerWithoutPrivateAttributes),
    screenshot: {
      bbox: { ...currentBbox.value },
    },
  };
  resetAndCloseForm();
  store.addSnapshot(snapshot);
}

function resetAndCloseForm() {
  createDialog.value = false;
  newName.value = "";
  newDescription.value = "";
  newTags.value = [];
  resetFormValidation();
}

function clearSelectedSnapshotItems() {
  selectedSnapshotItems.value = [];
}

function removeSnapshot(name: string): void {
  store.removeSnapshot(name);
}

async function screenshotViewport() {
  const map = firstMap.value;
  if (!map) {
    return;
  }
  const layers = map
    .layers()
    .filter(
      (layer) =>
        layer !== bboxLayer.value &&
        layer.node().css("visibility") !== "hidden",
    );
  map.screenshot(layers).then((image: string) => {
    const params = {
      href: image,
      download: "viewport_screenshot.png",
    };
    downloadToClient(params);
  });
}

async function snapshotWithAnnotations() {
  const map = firstMap.value;
  if (!map) {
    return;
  }

  const layers = map
    .layers()
    .filter(
      (layer) =>
        layer !== bboxLayer.value &&
        layer.node().css("visibility") !== "hidden",
    );

  const fullScreenshot = await map.screenshot(layers);

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }

  const img = new Image();

  await new Promise((resolve) => {
    img.onload = resolve;
    img.src = fullScreenshot;
  });

  const topLeft = map.gcsToDisplay({
    x: bboxLeft.value,
    y: bboxTop.value,
  });
  const bottomRight = map.gcsToDisplay({
    x: bboxRight.value,
    y: bboxBottom.value,
  });

  const width = bottomRight.x - topLeft.x;
  const height = bottomRight.y - topLeft.y;

  canvas.width = width;
  canvas.height = height;

  ctx.drawImage(img, topLeft.x, topLeft.y, width, height, 0, 0, width, height);

  if (addScalebar.value) {
    drawScalebarOnCanvas(
      ctx,
      canvas.width,
      canvas.height,
      currentScalebarSpec.value,
    );
  }

  const croppedScreenshot = canvas.toDataURL("image/png");

  const params = {
    href: croppedScreenshot,
    download: "image_with_annotations.png",
  };
  downloadToClient(params);
}

async function downloadImagesForCurrentState() {
  const datasetId = store.dataset?.id;
  const configuration = store.configuration;
  if (!datasetId || !configuration || downloading.value) {
    return;
  }
  const location = { ...store.currentLocation };
  const boundingBox = { ...currentBbox.value };
  const options = imageDownloadOptions();
  const scalebarSpec = imageDownloadScalebar.value
    ? buildScalebarSpec(boundingBox)
    : null;

  downloading.value = true;
  downloadError.value = "";

  try {
    const urls = await getUrlsForSnapshot(
      location,
      boundingBox,
      datasetId,
      newName.value,
      // Use store.layers (configuration.layers merged with the per-user
      // datasetView contrast overrides) so the downloaded contrast matches
      // what's on screen — consistent with snapshot and movie downloads.
      store.layers,
      configuration.name,
      options,
    );
    await downloadUrls(urls.map((url) => ({ url, scalebarSpec })));
  } catch (error) {
    downloadError.value =
      error instanceof Error
        ? `Snapshot download failed: ${error.message}`
        : "Snapshot download failed. Please try again.";
    logError("Snapshot download failed:", error);
  } finally {
    downloading.value = false;
  }
}

async function downloadImagesForAllSnapshots() {
  const configuration = store.configuration;
  if (!configuration) {
    return;
  }
  const snapshots = configuration.snapshots || [];
  await downloadImagesForSetOfSnapshots(snapshots);
}

async function downloadImagesForSelectedSnapshots() {
  const configuration = store.configuration;
  if (!configuration) {
    return;
  }
  const selected = selectedSnapshots.value;
  if (selected.length === 0) {
    return;
  }
  await downloadImagesForSetOfSnapshots(selected);
}

async function downloadImagesForSetOfSnapshots(snapshots: ISnapshot[]) {
  if (downloading.value || snapshots.length === 0) return;
  const configurationName = store.configuration?.name;
  const configurationId = store.configuration?.id;
  if (configurationName === undefined || configurationId === undefined) {
    return;
  }
  const options = imageDownloadOptions();
  const exports = snapshots.map((snapshot) => ({
    ...snapshot,
    layers: snapshot.layers.map((layer) =>
      cloneDeep(copyLayerWithoutPrivateAttributes(layer)),
    ),
    screenshot: { bbox: { ...snapshot.screenshot.bbox } },
  }));
  // Snapshots can be of different datasets of the collection, each drawn at
  // its own pixel size (unless the user typed one in), so each scale bar is
  // sized once every snapshot's dataset is known.
  const scalebarInputs = imageDownloadScalebar.value
    ? scalebarSpecInputs()
    : null;
  const manualPixel =
    pixelSizeMode.value === "manual" && manualPixelSize.value
      ? { ...manualPixelSize.value }
      : null;
  downloading.value = true;
  downloadError.value = "";

  let progressId: string | undefined;
  try {
    progressId = await progress.create({
      type: ProgressType.SNAPSHOT_BATCH_DOWNLOAD,
      title: "Downloading snapshot images",
    });
    const snapshotUrls: {
      urls: URL[];
      datasetView: IDatasetView;
      bbox: IGeoJSBounds;
    }[] = [];
    const totalSnapshots = exports.length;

    for (let i = 0; i < totalSnapshots; i++) {
      const snapshot = exports[i];

      progress.update({
        id: progressId,
        progress: i,
        total: totalSnapshots,
        title: `Processing snapshot ${i + 1} of ${totalSnapshots}`,
      });

      const datasetView = await store.api.getDatasetView(
        snapshot.datasetViewId,
      );
      const currentUrls = await getUrlsForSnapshot(
        snapshot,
        snapshot.screenshot.bbox,
        datasetView.datasetId,
        snapshot.name,
        snapshot.layers,
        configurationName,
        options,
      );
      snapshotUrls.push({
        urls: currentUrls,
        datasetView,
        bbox: snapshot.screenshot.bbox,
      });
    }

    // Each snapshot's bar is sized with the view it was taken in: a dataset
    // can have several views in one collection.
    const scalesByView =
      scalebarInputs && !manualPixel
        ? await store.resolveScalesForViews({
            configurationId,
            datasetViews: [
              ...new Map(
                snapshotUrls.map(({ datasetView }) => [
                  datasetView.id,
                  datasetView,
                ]),
              ).values(),
            ],
          })
        : null;
    const allUrls: IDownloadUrlItem[] = snapshotUrls.flatMap(
      ({ urls, datasetView, bbox }) => {
        const scalebarSpec = scalebarInputs
          ? buildScalebarSpec(
              bbox,
              manualPixel ??
                scalebarPixelSize(scalesByView?.get(datasetView.id)?.pixelSize),
              scalebarInputs,
            )
          : null;
        return urls.map((url) => ({ url, scalebarSpec }));
      },
    );

    progress.update({
      id: progressId,
      progress: totalSnapshots,
      total: totalSnapshots,
      title: "Downloading files...",
    });

    await downloadUrls(allUrls, progressId);
  } catch (error) {
    downloadError.value =
      error instanceof Error
        ? `Snapshot download failed: ${error.message}`
        : "Snapshot download failed. Please try again.";
    logError("Snapshot download failed:", error);
  } finally {
    if (progressId !== undefined) {
      progress.complete(progressId);
    }
    downloading.value = false;
  }
}

async function getUrlsForSnapshot(
  location: IDatasetLocation,
  boundingBox: IGeoJSBounds,
  datasetId: string,
  name: string,
  layers: IDisplayLayer[],
  configurationName: string,
  options = imageDownloadOptions(),
) {
  // Snapshot every live input before fetching a dataset or histogram.
  location = { xy: location.xy, z: location.z, time: location.time };
  boundingBox = { ...boundingBox };
  layers = layers.map((layer) =>
    cloneDeep(copyLayerWithoutPrivateAttributes(layer)),
  );
  const dataset =
    store.dataset?.id === datasetId
      ? store.dataset
      : await girderResources.getDataset({ id: datasetId });
  if (!dataset) throw new Error("Snapshot dataset is unavailable.");

  const anyImage = dataset.anyImage();
  if (!anyImage) throw new Error("Snapshot dataset has no images.");
  const itemId = anyImage.item._id;

  const dateStr = formatDate(new Date());
  const extension = options.format === "tiled" ? "tiff" : options.format;

  if (
    boundingBox.left >= dataset.width ||
    boundingBox.top >= dataset.height ||
    boundingBox.right <= 0 ||
    boundingBox.bottom <= 0
  ) {
    throw new Error(
      "Snapshot crop is outside the image. Set a crop within the dataset.",
    );
  }
  // The server reads only the part of the crop inside the image, so size the
  // output (and decide whether it is downsampled) from that part.
  const imageCrop = {
    left: Math.max(0, boundingBox.left),
    top: Math.max(0, boundingBox.top),
    right: Math.min(dataset.width, boundingBox.right),
    bottom: Math.min(dataset.height, boundingBox.bottom),
  };
  const useRawRegion = options.mode === "channels" && options.format === "tiff";
  const params = getDownloadParameters(
    imageCrop,
    options.format,
    useRawRegion
      ? Math.min(maxPixels, rawRegionMaxPixels(anyImage.tileinfo))
      : maxPixels,
    options.jpegQuality,
  );
  const downsampled =
    params.width! < imageCrop.right - imageCrop.left ||
    params.height! < imageCrop.bottom - imageCrop.top;
  const apiRoot = store.girderRest.apiRoot;
  // Raw channels keep the source bit depth; tiles/region would return a
  // TIFF divided down to 8 bits.
  const baseUrl = getBaseURLFromDownloadParameters(
    params,
    itemId,
    apiRoot,
    useRawRegion ? "raw_region" : "tiles/region",
  );

  const urls: URL[] = [];
  const across = options.across;
  const exportLayers = snapshotLayers(layers, across);
  const expanded = Object.values(across).some(Boolean);
  for (const exportLocation of snapshotLocations(dataset, location, across)) {
    const coordinateSuffix = expanded
      ? ` - XY${exportLocation.xy + 1}_T${exportLocation.time + 1}_Z${exportLocation.z + 1}`
      : "";
    if (options.mode === "channels") {
      const channelUrls = getChannelsDownloadUrls(
        baseUrl,
        options.channel,
        dataset,
        exportLocation,
      );
      for (const { url, channel } of channelUrls) {
        const channelName =
          dataset.channelNames.get(channel) ?? "Unknown channel";
        const { fileName, shortened } = buildSnapshotFilename({
          snapshotName: name,
          label: channelName,
          datasetName: dataset.name,
          configurationName,
          dateStr,
          coordinateSuffix,
          extension,
        });
        url.searchParams.set("contentDispositionFilename", fileName);
        if (shortened) shortenedFilenameUrls.add(url);
        if (downsampled) downsampledUrls.add(url);
        cropWidthByUrl.set(url, imageCrop.right - imageCrop.left);
        urls.push(url);
      }
    } else {
      const layerUrls = await getLayersDownloadUrls(
        baseUrl,
        options.layer,
        exportLayers,
        dataset,
        exportLocation,
        store.api,
      );
      for (const { url, layerIds } of layerUrls) {
        const layerNames = layerIds.map(
          (layerId) =>
            layers.find((layer) => layer.id === layerId)?.name ??
            "Unknown layer",
        );
        const { fileName, shortened } = buildSnapshotFilename({
          snapshotName: name,
          label: layerNames.join(" "),
          datasetName: dataset.name,
          configurationName,
          dateStr,
          coordinateSuffix,
          extension,
        });
        url.searchParams.set("contentDispositionFilename", fileName);
        if (shortened) shortenedFilenameUrls.add(url);
        if (downsampled) downsampledUrls.add(url);
        cropWidthByUrl.set(url, imageCrop.right - imageCrop.left);
        urls.push(url);
      }
    }
  }
  return urls;
}

async function addScalebarToImageBuffer(
  data: ArrayBuffer,
  spec: IScalebarSpec,
): Promise<ArrayBuffer> {
  const blob = new Blob([data], { type: "image/png" });
  const imageUrl = URL.createObjectURL(blob);

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = imageUrl;
  });

  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Failed to get canvas context");

  ctx.drawImage(img, 0, 0);

  drawScalebarOnCanvas(ctx, canvas.width, canvas.height, spec);

  URL.revokeObjectURL(imageUrl);

  const annotatedBlob = await new Promise<Blob>((resolve) => {
    canvas.toBlob((blob) => resolve(blob!), "image/png");
  });
  return await annotatedBlob.arrayBuffer();
}

// Each URL carries its own scalebar spec (or null for no scalebar) so that a
// batch of snapshots with different bounding boxes each gets a correctly sized
// bar rather than the current view's.
async function downloadUrls(
  urls: IDownloadUrlItem[],
  batchProgressId?: string,
) {
  if (urls.length <= 0) {
    return;
  }
  const shortenedNames = urls.some(({ url }) => shortenedFilenameUrls.has(url));
  const downsampled = urls.some(({ url }) => downsampledUrls.has(url));
  const warnAboutAdjustedFiles = () => {
    if (shortenedNames) {
      progress.createNotification({
        type: NotificationType.WARNING,
        title: "File names shortened",
        message:
          'Some file names were too long to save or unzip reliably, so their longest parts (collection and dataset names first) were shortened with "...". XY/T/Z positions are always kept.',
        timeout: 10,
      });
    }
    if (downsampled) {
      progress.createNotification({
        type: NotificationType.WARNING,
        title: "Image too large: downsampled",
        message:
          "The crop is too large to export at full resolution, so the image was downsampled to fit, and its pixel values may be averaged. Use a smaller crop to export full-resolution raw values.",
        timeout: 10,
      });
    }
  };

  if (urls.length === 1) {
    const { url, scalebarSpec } = urls[0];
    // Direct navigation does not carry the client's authentication header.
    // Use the same authenticated binary fetch for a single image and a ZIP.
    const data = await store.api.getSnapshotImage(url);
    const finalData = scalebarSpec
      ? await addScalebarToImageBuffer(
          data,
          scalebarSpecForUrl(url, scalebarSpec),
        )
      : data;
    const objectUrl = URL.createObjectURL(new Blob([finalData]));
    try {
      downloadToClient({
        href: objectUrl,
        download: sanitizeSnapshotFilename(
          url.searchParams.get("contentDispositionFilename") || "snapshot.png",
        ),
      });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
    warnAboutAdjustedFiles();
    return;
  }

  const progressId =
    batchProgressId ??
    (await progress.create({
      type: ProgressType.SNAPSHOT_BATCH_DOWNLOAD,
      title: "Downloading snapshot images",
    }));
  const zip: Zip = new Zip();
  try {
    const zipChunks: Uint8Array[] = [];
    const zipDone: Promise<Blob> = new Promise((resolve, reject) => {
      zip.ondata = (err: Error | null, data: Uint8Array, final: boolean) => {
        if (!err) {
          zipChunks.push(data);
          if (final) {
            resolve(new Blob(zipChunks as BlobPart[]));
          }
        } else {
          reject(err);
        }
      };
    });

    // A compression error can arrive while the next network request is pending.
    // Attach a handler immediately; awaiting zipDone below still reports it.
    void zipDone.catch(() => {});
    const deflateOptions: DeflateOptions = {
      level: ["jpeg", "png"].includes(format.value) ? 0 : 9,
    };
    const filenames: Set<string> = new Set();
    const zipEntries = urls.map(({ url, scalebarSpec }) => ({
      url,
      scalebarSpec,
      fileName: getUniqueZipEntryName(
        url.searchParams.get("contentDispositionFilename") || "snapshot",
        filenames,
      ),
    }));
    // The region endpoint serves one image per request. Process sequentially
    // so a large stack does not allocate all decoded crops at once.
    for (const [
      index,
      { url, scalebarSpec, fileName },
    ] of zipEntries.entries()) {
      progress.update({
        id: progressId,
        progress: index,
        total: zipEntries.length,
        title: `Downloading image ${index + 1} of ${zipEntries.length}`,
      });
      const data = await store.api.getSnapshotImage(url);

      const finalData = scalebarSpec
        ? await addScalebarToImageBuffer(
            data,
            scalebarSpecForUrl(url, scalebarSpec),
          )
        : data;

      const zipFile = new ZipDeflate(fileName, deflateOptions);
      zip.add(zipFile);
      zipFile.push(new Uint8Array(finalData), true);
    }

    zip.end();

    const blob = await zipDone;
    const dataURL = URL.createObjectURL(blob);
    const params = {
      href: dataURL,
      download: "snapshot.zip",
    };
    downloadToClient(params);
    URL.revokeObjectURL(dataURL);
    warnAboutAdjustedFiles();
  } finally {
    zip.terminate();
    if (!batchProgressId) progress.complete(progressId);
  }
}

async function getUrlsForMovie(
  timePoints: number[],
  datasetId: string,
  boundingBox: IGeoJSBounds,
  layers: IDisplayLayer[],
  location: IDatasetLocation,
): Promise<URL[]> {
  const dataset =
    store.dataset?.id === datasetId
      ? store.dataset
      : await girderResources.getDataset({ id: datasetId });
  if (!dataset) {
    throw new Error("Dataset not found");
  }

  const anyImage = dataset.anyImage();
  if (!anyImage) {
    throw new Error("No image found in dataset");
  }
  const itemId = anyImage.item._id;

  const params = getDownloadParameters(boundingBox, "png", maxMoviePixels, 95);

  const apiRoot = store.girderRest.apiRoot;
  const baseUrl = getBaseURLFromDownloadParameters(params, itemId, apiRoot);

  const urls: URL[] = [];
  for (const time of timePoints) {
    const currentLocation = { ...location, time };
    const layerUrls = await getLayersDownloadUrls(
      baseUrl,
      "composite",
      layers,
      dataset,
      currentLocation,
      store.api,
    );

    if (layerUrls.length === 0) {
      throw new Error("No layers available for download");
    }

    urls.push(layerUrls[0].url);
  }

  return urls;
}

async function waitForRenderingComplete() {
  const map = firstMap.value;
  if (!map) {
    return;
  }

  const waitForMapDraw = new Promise<void>((resolve) => {
    const onDrawEnd = () => {
      map.geoOff(geojs.event.drawEnd, onDrawEnd);
      resolve();
    };

    map.geoOn(geojs.event.drawEnd, onDrawEnd);

    setTimeout(resolve, 5000);
  });

  await waitForMapDraw;

  await new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve)),
  );

  await new Promise((resolve) => setTimeout(resolve, 2000));
}

async function getUrlsForMovieWithAnnotations(
  timePoints: number[],
  datasetId: string,
): Promise<string[]> {
  const dataset =
    store.dataset?.id === datasetId
      ? store.dataset
      : await girderResources.getDataset({ id: datasetId });
  if (!dataset) {
    throw new Error("Dataset not found");
  }

  const map = firstMap.value;
  if (!map) {
    throw new Error("Map not available");
  }

  const dataUrls: string[] = [];

  const progressId = await progress.create({
    type: ProgressType.MOVIE_GENERATION,
    title: "Capturing frames with annotations",
  });

  // Capture steps the viewer through every time point: put it back where
  // the user was afterwards, whether the capture finished or failed.
  const originalTime = store.time;
  const originalDatasetId = store.dataset?.id;
  const originalViewId = store.datasetView?.id;
  const isOriginalView = () =>
    store.dataset?.id === originalDatasetId &&
    store.datasetView?.id === originalViewId;
  // The old map keeps answering screenshots after a navigation, so nothing
  // else stops the loop: it would step the time of whichever view is open.
  // The map is checked too: leaving and coming back to the same view within
  // one render wait replaces it, and the frames would be the dead map's.
  const stopIfViewChanged = () => {
    if (!isOriginalView() || firstMap.value !== map) {
      throw new Error("the view changed during the capture");
    }
  };
  try {
    for (let i = 0; i < timePoints.length; i++) {
      const timePoint = timePoints[i];

      stopIfViewChanged();
      store.setTime(timePoint);

      await waitForRenderingComplete();
      stopIfViewChanged();

      const visibleLayers = map
        .layers()
        .filter(
          (layer) =>
            layer !== bboxLayer.value &&
            layer.node().css("visibility") !== "hidden",
        );

      const fullScreenshot = await map.screenshot(visibleLayers);

      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        throw new Error("Failed to get canvas context");
      }

      const img = new Image();

      await new Promise((resolve) => {
        img.onload = resolve;
        img.src = fullScreenshot;
      });

      const topLeft = map.gcsToDisplay({
        x: bboxLeft.value,
        y: bboxTop.value,
      });
      const bottomRight = map.gcsToDisplay({
        x: bboxRight.value,
        y: bboxBottom.value,
      });

      const width = bottomRight.x - topLeft.x;
      const height = bottomRight.y - topLeft.y;

      canvas.width = width;
      canvas.height = height;

      ctx.drawImage(
        img,
        topLeft.x,
        topLeft.y,
        width,
        height,
        0,
        0,
        width,
        height,
      );

      if (addScalebar.value) {
        drawScalebarOnCanvas(ctx, width, height, currentScalebarSpec.value);
      }

      const dataUrl = canvas.toDataURL("image/png");
      dataUrls.push(dataUrl);

      progress.update({
        id: progressId,
        progress: i + 1,
        total: timePoints.length,
        title: `Capturing frame ${i + 1} of ${timePoints.length}`,
      });
    }
  } finally {
    progress.complete(progressId);
    // Only where it was captured: after a navigation mid-capture this time
    // belongs to another view, and setting it there would be saved there.
    if (isOriginalView()) {
      store.setTime(originalTime);
    }
  }

  return dataUrls;
}

async function handleMovieDownload(params: any) {
  const dataset = store.dataset;
  if (!dataset || downloading.value) return;

  downloading.value = true;
  downloadError.value = "";
  try {
    const timePoints = Array.from(
      { length: params.endTime - params.startTime + 1 },
      (_, i) => params.startTime + i,
    );

    let urls: URL[] | string[] = [];
    if (addAnnotationsToMovie.value) {
      urls = await getUrlsForMovieWithAnnotations(timePoints, dataset.id);
    } else {
      urls = await getUrlsForMovie(
        timePoints,
        dataset.id,
        currentBbox.value,
        store.layers,
        store.currentLocation,
      );
    }

    switch (params.format) {
      case MovieFormat.ZIP:
        await downloadMovieAsZippedImageSequence(params, urls);
        break;
      case MovieFormat.GIF:
        await downloadMovieAsGif(params, urls);
        break;
      case MovieFormat.MP4:
        await downloadMovieAsVideo(params, urls, true);
        break;
      case MovieFormat.WEBM:
        await downloadMovieAsVideo(params, urls, false);
        break;
      default:
        logError("Unknown format:", params.format);
    }
  } catch (error) {
    downloadError.value =
      error instanceof Error
        ? `Movie download failed: ${error.message}`
        : "Movie download failed. Please try again.";
    logError("Movie download failed:", error);
  } finally {
    downloading.value = false;
  }
}

async function downloadMovieAsZippedImageSequence(
  params: {
    startTime: number;
    endTime: number;
    fps: number;
    shouldAddTimeStamp: boolean;
    initialTimeStampTime: number;
    timeStampStep: number;
    timeStampUnits: string;
  },
  urls: URL[] | string[],
) {
  const progressId = await progress.create({
    type: ProgressType.MOVIE_GENERATION,
    title: "Generating ZIP sequence",
  });

  try {
    const zip = new Zip();
    const zipChunks: Uint8Array[] = [];
    const zipDone: Promise<Blob> = new Promise((resolve, reject) => {
      zip.ondata = (err: Error | null, data: Uint8Array, final: boolean) => {
        if (!err) {
          zipChunks.push(data);
          if (final) {
            resolve(new Blob(zipChunks as BlobPart[]));
          }
        } else {
          reject(err);
        }
      };
    });

    const deflateOptions: DeflateOptions = {
      level: 0,
    };

    for (let i = 0; i < urls.length; i++) {
      let imageData: ArrayBuffer;
      let imageUrl: string;

      if (typeof urls[i] === "string") {
        const dataUrl = urls[i] as string;
        const base64Data = dataUrl.split(",")[1];
        const binaryData = atob(base64Data);
        const byteArray = new Uint8Array(binaryData.length);
        for (let j = 0; j < binaryData.length; j++) {
          byteArray[j] = binaryData.charCodeAt(j);
        }
        imageData = byteArray.buffer;
        imageUrl = dataUrl;
      } else {
        const response = await store.girderRest.get((urls[i] as URL).href, {
          responseType: "arraybuffer",
        });
        imageData = response.data;
        const blob = new Blob([imageData], { type: "image/png" });
        imageUrl = URL.createObjectURL(blob);
      }

      if (params.shouldAddTimeStamp || addScalebar.value) {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = imageUrl;
        });

        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Failed to get canvas context");

        ctx.drawImage(img, 0, 0);

        if (addScalebar.value) {
          drawScalebarOnCanvas(
            ctx,
            canvas.width,
            canvas.height,
            currentScalebarSpec.value,
          );
        }

        URL.revokeObjectURL(imageUrl);

        if (params.shouldAddTimeStamp) {
          addTimeStampToCanvas(canvas, params, i);
        }

        const annotatedBlob = await new Promise<Blob>((resolve) => {
          canvas.toBlob((blob) => resolve(blob!), "image/png");
        });

        const arrayBuffer = await annotatedBlob.arrayBuffer();

        const fileName = `frame${(i + 1).toString().padStart(4, "0")}.png`;
        const zipFile = new ZipDeflate(fileName, deflateOptions);
        zip.add(zipFile);
        zipFile.push(new Uint8Array(arrayBuffer), true);
      } else {
        const fileName = `frame${(i + 1).toString().padStart(4, "0")}.png`;
        const zipFile = new ZipDeflate(fileName, deflateOptions);
        zip.add(zipFile);
        zipFile.push(new Uint8Array(imageData), true);

        if (typeof urls[i] !== "string") {
          URL.revokeObjectURL(imageUrl);
        }
      }

      progress.update({
        id: progressId,
        progress: i + 1,
        total: urls.length,
        title: "Processing frame",
      });
    }

    zip.end();
    const blob = await zipDone;

    const url = URL.createObjectURL(blob);
    downloadToClient({
      href: url,
      download: `timelapse_${params.startTime}_${params.endTime}.zip`,
    });
    URL.revokeObjectURL(url);
  } finally {
    progress.complete(progressId);
  }
}

async function downloadMovieAsGif(
  params: {
    startTime: number;
    endTime: number;
    fps: number;
    shouldAddTimeStamp: boolean;
    initialTimeStampTime: number;
    timeStampStep: number;
    timeStampUnits: string;
  },
  urls: URL[] | string[],
) {
  const progressId = await progress.create({
    type: ProgressType.MOVIE_GENERATION,
    title: "Generating GIF",
  });

  try {
    const gifOptions: IGifOptions = {
      workers: 4,
      quality: 10,
      workerScript: "/gif.worker.js",
      width: null,
      height: null,
      workerOptions: {
        willReadFrequently: true,
      },
    };
    const gif = new GIF(gifOptions);

    const totalFrames = urls.length;

    for (let i = 0; i < urls.length; i++) {
      let imageUrl: string;
      if (typeof urls[i] === "string") {
        imageUrl = urls[i] as string;
      } else {
        const { data } = await store.girderRest.get((urls[i] as URL).href, {
          responseType: "arraybuffer",
        });
        const blob = new Blob([data], { type: "image/png" });
        imageUrl = URL.createObjectURL(blob);
      }

      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => {
          if (params.shouldAddTimeStamp || addScalebar.value) {
            const canvas = document.createElement("canvas");
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("Failed to get canvas context");

            ctx.drawImage(img, 0, 0);

            if (addScalebar.value) {
              drawScalebarOnCanvas(
                ctx,
                canvas.width,
                canvas.height,
                currentScalebarSpec.value,
              );
            }

            if (params.shouldAddTimeStamp) {
              addTimeStampToCanvas(canvas, params, i);
            }

            gif.addFrame(canvas, { delay: 1000 / params.fps });
          } else {
            gif.addFrame(img, { delay: 1000 / params.fps });
          }

          progress.update({
            id: progressId,
            progress: i + 1,
            total: totalFrames * 2,
            title: "Loading frame",
          });

          if (typeof urls[i] !== "string") {
            URL.revokeObjectURL(imageUrl);
          }

          resolve();
        };
        img.onerror = reject;
        img.src = imageUrl;
      });
    }

    const gifBlob = await new Promise<Blob>((resolve) => {
      gif.on("progress", (progressValue: number) => {
        progress.update({
          id: progressId,
          progress: totalFrames + Math.floor(progressValue * totalFrames),
          total: totalFrames * 2,
          title: `Rendering GIF: ${Math.round(progressValue * 100)}%`,
        });
      });

      gif.on("finished", (blob: Blob) => {
        resolve(blob);
      });

      gif.render();
    });

    const url = URL.createObjectURL(gifBlob);
    downloadToClient({
      href: url,
      download: `timelapse_${params.startTime}_${params.endTime}.gif`,
    });
    URL.revokeObjectURL(url);
  } finally {
    progress.complete(progressId);
  }
}

async function downloadMovieAsVideo(
  params: {
    startTime: number;
    endTime: number;
    fps: number;
    shouldAddTimeStamp: boolean;
    initialTimeStampTime: number;
    timeStampStep: number;
    timeStampUnits: string;
  },
  urls: URL[] | string[],
  preferMp4: boolean,
) {
  const mimeType = getSupportedVideoMimeType(preferMp4);
  if (!mimeType) {
    throw new Error("No supported video format found in this browser");
  }
  const fileExtension = getVideoFileExtension(mimeType);
  const formatLabel = fileExtension.toUpperCase();

  const progressId = await progress.create({
    type: ProgressType.MOVIE_GENERATION,
    title: `Generating ${formatLabel} video`,
  });

  try {
    let firstFrameUrl: string;
    if (typeof urls[0] === "string") {
      firstFrameUrl = urls[0] as string;
    } else {
      const firstFrameResponse = await store.girderRest.get(
        (urls[0] as URL).href,
        {
          responseType: "arraybuffer",
        },
      );
      const firstFrameBlob = new Blob([firstFrameResponse.data], {
        type: "image/png",
      });
      firstFrameUrl = URL.createObjectURL(firstFrameBlob);
    }

    const firstImage = await new Promise<HTMLImageElement>(
      (resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = firstFrameUrl;
      },
    );

    if (typeof urls[0] !== "string") {
      URL.revokeObjectURL(firstFrameUrl);
    }

    const canvas = document.createElement("canvas");
    canvas.width = firstImage.width;
    canvas.height = firstImage.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Failed to get canvas context");

    const stream = canvas.captureStream(params.fps);
    const mediaRecorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 8000000,
    });

    const chunks: Blob[] = [];
    mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    mediaRecorder.start();

    let currentFrame = 0;
    const frameDuration = 1000 / params.fps;

    const processNextFrame = async () => {
      if (currentFrame >= urls.length) {
        mediaRecorder.stop();
        return;
      }

      let imageUrl: string;
      if (typeof urls[currentFrame] === "string") {
        imageUrl = urls[currentFrame] as string;
      } else {
        const { data } = await store.girderRest.get(
          (urls[currentFrame] as URL).href,
          {
            responseType: "arraybuffer",
          },
        );
        const blob = new Blob([data], { type: "image/png" });
        imageUrl = URL.createObjectURL(blob);
      }

      await new Promise<void>((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

          if (typeof urls[currentFrame] !== "string") {
            URL.revokeObjectURL(imageUrl);
          }

          resolve();
        };
        img.onerror = reject;
        img.src = imageUrl;
      });

      if (addScalebar.value) {
        drawScalebarOnCanvas(
          ctx,
          canvas.width,
          canvas.height,
          currentScalebarSpec.value,
        );
      }

      if (params.shouldAddTimeStamp) {
        addTimeStampToCanvas(canvas, params, currentFrame);
      }

      progress.update({
        id: progressId,
        progress: currentFrame + 1,
        total: urls.length,
        title: "Processing frame",
      });

      currentFrame++;
      setTimeout(processNextFrame, frameDuration);
    };

    const videoBlob = await new Promise<Blob>((resolve) => {
      mediaRecorder.onstop = () => {
        const blob = new Blob(chunks, { type: mimeType });
        resolve(blob);
      };
      processNextFrame();
    });

    stream.getTracks().forEach((track) => track.stop());

    const url = URL.createObjectURL(videoBlob);
    downloadToClient({
      href: url,
      download: `timelapse_${params.startTime}_${params.endTime}.${fileExtension}`,
    });
    URL.revokeObjectURL(url);
  } finally {
    progress.complete(progressId);
  }
}

function addTimeStampToCanvas(
  canvas: HTMLCanvasElement,
  params: {
    initialTimeStampTime: number;
    timeStampStep: number;
    timeStampUnits: string;
  },
  frameIndex: number,
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Failed to get canvas context");

  ctx.fillStyle = "white";
  ctx.strokeStyle = "black";
  ctx.lineWidth = 3;
  ctx.font = "24px Arial";
  ctx.textBaseline = "bottom";
  ctx.textAlign = "left";

  const timeText = `T=${params.initialTimeStampTime + frameIndex * params.timeStampStep} ${params.timeStampUnits}`;
  ctx.strokeText(timeText, 10, canvas.height - 10);
  ctx.fillText(timeText, 10, canvas.height - 10);
}

function drawScalebarOnCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  spec: IScalebarSpec,
) {
  // The scalebar length in `spec` is in dataset pixels. The canvas we draw onto
  // is rarely 1:1 with dataset pixels: region downloads are downsampled to stay
  // under `maxPixels`, and screenshot-based canvases are in display (screen)
  // pixels. Both span the same horizontal extent as the bounding box, so
  // convert dataset pixels to canvas pixels using that ratio. Without this the
  // on-screen scalebar (drawn by GeoJS in image coordinates) and the downloaded
  // scalebar disagree whenever the canvas isn't at native scale.
  const canvasPixelsPerDatasetPixel =
    spec.datasetPixelWidth > 0 ? width / spec.datasetPixelWidth : 1;
  const scalebarLength =
    spec.lengthInDatasetPixels * canvasPixelsPerDatasetPixel;
  const maxDim = Math.max(width, height);

  const padding = Math.max(10, Math.min(40, 0.02 * maxDim));
  const lineWidth = Math.max(3, Math.min(12, 0.008 * maxDim));
  const fontSize = Math.max(12, Math.min(24, 0.02 * maxDim));

  ctx.strokeStyle = spec.color ?? snapshotScalebarColor.value;
  ctx.fillStyle = spec.color ?? snapshotScalebarColor.value;
  ctx.lineWidth = lineWidth;

  ctx.beginPath();
  ctx.moveTo(width - padding, height - padding);
  ctx.lineTo(width - padding - scalebarLength, height - padding);
  ctx.stroke();

  if (spec.showText ?? addScalebarText.value) {
    ctx.font = `${fontSize}px Arial`;
    ctx.textBaseline = "bottom";
    ctx.textAlign = "right";
    ctx.fillText(spec.label, width - padding, height - padding - lineWidth);
  }
}

// --- Watchers ---

// "Go to snapshot: …" from the command palette: load it exactly as clicking
// its row does. Cleared once taken, so asking twice is still a change.
watch(snapshotLoadRequest, (snapshot) => {
  if (!snapshot) {
    return;
  }
  snapshotLoadRequest.value = null;
  // A row click's rejection is caught by Vue's event-handler wrapper; a
  // watcher callback has no such cover.
  applySnapshot(snapshot).catch((error) => {
    logError("Failed to load the snapshot from the command palette", error);
  });
});

watch(
  () => props.snapshotVisible,
  () => {
    showSnapshot(props.snapshotVisible);
    if (props.snapshotVisible) {
      markCurrentArea();
      drawBoundingBox();
    }
  },
);

watch(downloadMode, () => {
  format.value = formatList.value[0].value;
});

// The overlay layer belongs to the map it was created on. When that map is
// replaced or goes away, drop the refs, and remove the layer and handlers
// from the old map only if it still holds the layer (an exited map has
// already deleted its layers), never from the new one.
function detachBoundingBox(oldMap: IGeoJSMap | undefined) {
  const layer = bboxLayer.value;
  bboxLayer.value = null;
  bboxAnnotation.value = null;
  scalebarAnnotation.value = null;
  if (!oldMap) {
    return;
  }
  oldMap.geoOff(geojs.event.annotation.mode, doneBoundingBox);
  oldMap.geoOff(geojs.event.annotation.coordinates, boundingBoxCoordinates);
  if (layer && oldMap.layers().includes(layer)) {
    oldMap.deleteLayer(layer);
    oldMap.draw();
  }
}

watch(firstMap, (_map, oldMap) => {
  detachBoundingBox(oldMap);
  if (props.snapshotVisible) {
    showSnapshot(true);
    markCurrentArea();
    drawBoundingBox();
  }
});

watch(snapshotScalebarColor, () => {
  if (scalebarAnnotation.value) {
    scalebarAnnotation.value.style({
      strokeColor: snapshotScalebarColor.value,
      strokeWidth: 3,
      strokeOpacity: 1,
    });
    bboxLayer.value?.draw();
  }
});

watch(selectedSnapshotItems, () => {
  selectedSnapshotItemsScope.value = snapshotSelectionScope.value;
});

watch(snapshotSelectionScope, () => {
  clearSelectedSnapshotItems();
});

// --- Expose ---

defineExpose({
  // Data refs
  movieDialog,
  jpegQuality,
  downloading,
  createDialog,
  newName,
  newDescription,
  newTags,
  isSaveSnapshotValid,
  selectedSnapshotItems,
  snapshotSearch,
  bboxLeft,
  bboxTop,
  bboxRight,
  bboxBottom,
  bboxLayer,
  bboxAnnotation,
  scalebarAnnotation,
  downloadMode,
  downloadAcross,
  downloadError,
  imageDownloadScalebar,
  exportLayer,
  exportChannel,
  format,
  layersOverwritePanel,
  overwrittingSnaphot,
  addScalebar,
  addScalebarText,
  scalebarSettingsDialog,
  snapshotScalebarColor,
  manualScalebarSettings,
  manualPixelSize,
  addAnnotationsToMovie,
  pixelSizeMode,
  scalebarMode,
  // Template ref
  saveSnapshotForm,
  // Constants
  tableHeaders,
  maxPixels,
  nameRules,
  // Computed properties
  isLoggedIn,
  formatList,
  bboxWidth,
  bboxHeight,
  unroll,
  geoJSMaps,
  firstMap,
  layerItems,
  channelItems,
  manualScalebarSettingsLength,
  manualScalebarSettingsUnit,
  manualPixelSizeLength,
  manualPixelSizeUnit,
  datasetPixelSize,
  formattedDatasetPixelSize,
  formattedScalebarSettings,
  pixelSize,
  scalebarSettings,
  scalebarLengthInPixels,
  currentScalebarSpec,
  snapshotList,
  currentSnapshot,
  selectedSnapshots,
  snapshotSelectionScope,
  pixelSizeUnitItems,
  scalebarSettingsUnitItems,
  // Functions
  sanitizeSnapshotFilename,
  getUniqueZipEntryName,
  isRotated,
  unitLengthToScalebarUnit,
  convertLengthToMeters,
  convertMetersToLength,
  guessIdealScalebar,
  idealScalebarForBbox,
  computeScalebarForBbox,
  buildScalebarSpec,
  prettyScalebarSettings,
  handlePixelSizeModeChange,
  handleScalebarModeChange,
  setBoundingBox,
  showSnapshot,
  markCurrentArea,
  scalebarVertices,
  setArea,
  drawBoundingBox,
  boundingBoxCoordinates,
  doneBoundingBox,
  areCurrentLayersCompatible,
  openConfigurationLayersOverwritePanel,
  changeDatasetViewContrasts,
  overwriteConfigurationLayers,
  loadSnapshot,
  updateFormValidation,
  resetFormValidation,
  saveSnapshot,
  resetAndCloseForm,
  clearSelectedSnapshotItems,
  removeSnapshot,
  screenshotViewport,
  snapshotWithAnnotations,
  downloadImagesForCurrentState,
  downloadImagesForAllSnapshots,
  downloadImagesForSelectedSnapshots,
  downloadImagesForSetOfSnapshots,
  getUrlsForSnapshot,
  addScalebarToImageBuffer,
  downloadUrls,
  getUrlsForMovie,
  waitForRenderingComplete,
  getUrlsForMovieWithAnnotations,
  handleMovieDownload,
  downloadMovieAsZippedImageSequence,
  downloadMovieAsGif,
  downloadMovieAsVideo,
  addTimeStampToCanvas,
  drawScalebarOnCanvas,
  scalebarSpecForUrl,
});
</script>
