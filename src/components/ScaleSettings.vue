<template>
  <v-alert
    v-if="pixelSizeConflictMessage"
    :type="conflictIsUnresolved ? 'warning' : 'info'"
    variant="tonal"
    density="compact"
    class="mb-2 pixel-size-conflict-alert"
  >
    <div>{{ pixelSizeConflictMessage }}</div>
    <div class="d-flex flex-wrap mt-2">
      <v-btn
        v-for="option in conflictOptions"
        :key="option.id"
        :class="`ma-1 pixel-size-option-${option.id}`"
        variant="outlined"
        size="small"
        :disabled="option.requiresConfigurationEdit && !canEditConfiguration"
        @click="option.apply"
      >
        {{ option.label }}
      </v-btn>
    </div>
  </v-alert>
  <v-list lines="two">
    <v-list-item v-for="(item, i) in scaleItems" :key="`item-${i}`">
      <span class="d-flex align-center">
        <div style="min-width: 10em">
          {{ item.text }}
        </div>
        <v-text-field
          :model-value="scales[item.key].value"
          @update:model-value="setScaleValueForItem(item, $event)"
          class="mx-2"
          hide-details
          density="compact"
          type="number"
          :disabled="configurationOnly && !canEditConfiguration"
        />
        <v-select
          :model-value="scales[item.key].unit"
          @update:model-value="setUnitValueForItem(item, $event)"
          class="mx-2 small-input"
          hide-details
          density="compact"
          :disabled="configurationOnly && !canEditConfiguration"
          :items="getUnitValues(item.unit)"
        />
        <template v-if="!configurationOnly">
          <div>
            <v-btn
              variant="outlined"
              color="primary"
              size="small"
              class="ma-1 d-flex reset-from-dataset"
              @click="resetFromDataset(item.key)"
            >
              Reset from dataset
            </v-btn>
            <v-btn
              variant="outlined"
              color="primary"
              size="small"
              class="ma-1 d-flex reset-from-collection"
              :disabled="!canResetFromCollection(item.key)"
              @click="resetFromCollection(item.key)"
            >
              Reset from collection
            </v-btn>
            <v-btn
              variant="outlined"
              color="primary"
              size="small"
              class="ma-1 d-flex save-in-collection"
              :disabled="!viewScales[item.key] || !canEditConfiguration"
              @click="saveInCollection(item.key)"
            >
              {{ saveInCollectionLabel(item.key) }}
            </v-btn>
          </div>
        </template>
      </span>
      <div
        v-if="item.key === 'pixelSize' && pixelSizeSourceText"
        class="text-caption text-medium-emphasis mt-1 pixel-size-source"
      >
        {{ pixelSizeSourceText }}
      </div>
      <div
        v-if="item.key === 'pixelSize' && !pixelSizeKnown"
        class="text-caption text-medium-emphasis mt-1 unknown-pixel-size-hint"
      >
        {{ unknownPixelSizeHint }}
      </div>
    </v-list-item>
    <v-list-item>
      <v-select
        :model-value="pixelSizePolicy"
        @update:model-value="setPixelSizePolicy"
        class="mx-2 mt-3 pixel-size-policy-select"
        label="Collection pixel size applies to"
        density="compact"
        hide-details
        :disabled="!canEditConfiguration"
        :items="pixelSizePolicyItems"
      />
    </v-list-item>
    <v-list-item>
      <pixel-scale-bar-setting class="mx-2" />
    </v-list-item>
    <span class="d-flex align-center">
      <color-picker-menu
        v-model="scalebarColor"
        class="mx-2"
        style="min-width: 200px"
      />
    </span>
  </v-list>
</template>

<script setup lang="ts">
import { computed } from "vue";
import store from "@/store/index";
import {
  IScaleInformation,
  IScales,
  TPixelSizePolicy,
  TUnitLength,
  TUnitTime,
  unitLengthOptions,
  unitTimeOptions,
} from "@/store/model";

import { convertLength, convertTime } from "@/utils/conversion";
import { getDatasetScales } from "@/store/GirderAPI";
import {
  describePixelSizeConflict,
  formatPixelSize,
  isKnownPixelSize,
  isSamePixelSize,
  isUnresolvedPixelSizeConflict,
} from "@/utils/scales";

import ColorPickerMenu from "@/components/ColorPickerMenu.vue";
import PixelScaleBarSetting from "@/components/PixelScaleBarSetting.vue";

interface IScaleItem {
  text: string;
  key: keyof IScales;
  unit: "time" | "length";
}

const props = withDefaults(
  defineProps<{
    configurationOnly?: boolean;
  }>(),
  { configurationOnly: false },
);

const viewScales = computed(() => store.viewScales);

// The store's normalized scales, so a legacy placeholder in a per-user view
// override (e.g. {1, "m"} from an old Reset from dataset) is edited as the
// unknown marker it is, not converted into a real size. The raw viewScales
// only says whether an override exists.
const scales = computed(() =>
  props.configurationOnly ? store.configurationScales : store.scales,
);

const pixelSizeKnown = computed(() => isKnownPixelSize(scales.value.pixelSize));

// "Unknown" also covers configurations created before the dataset's tile
// metadata was read, so the file may be calibrated after all.
const unknownPixelSizeHint = computed(
  () =>
    "No physical pixel size is set. Enter one to show a distance scale bar " +
    "and measure in physical units" +
    (props.configurationOnly
      ? "."
      : ", or use Reset from dataset if the image file is calibrated."),
);

// ---- Pixel size provenance and conflicts ----
// A collection can hold datasets of different pixel sizes, so the store
// resolves each dataset's own (see resolvePixelSize). The configuration-only
// editor has no dataset open, so it shows none of this.

const pixelSizeResolution = computed(() =>
  props.configurationOnly ? null : store.pixelSizeResolution,
);

// Writing the policy or the collection value needs write access to the
// collection itself (the backend enforces it; this avoids offering a save
// that fails).
const canEditConfiguration = computed(() => store.canEditConfiguration);

const conflictIsUnresolved = computed(
  () =>
    !!pixelSizeResolution.value &&
    isUnresolvedPixelSizeConflict(pixelSizeResolution.value),
);

const pixelSizeConflictMessage = computed(() =>
  pixelSizeResolution.value
    ? describePixelSizeConflict(pixelSizeResolution.value)
    : null,
);

const pixelSizeSourceText = computed(() => {
  // The collection editor has no image open: say which images its value
  // reaches, since under "calibration" a calibrated image ignores it.
  if (props.configurationOnly) {
    if (!pixelSizeKnown.value) {
      return null;
    }
    return pixelSizePolicy.value === "collection"
      ? "Used for every image of the collection, overriding their files' " +
          "calibration."
      : "Used for images whose files have no calibration. Calibrated " +
          "images use their own pixel size.";
  }
  const resolution = pixelSizeResolution.value;
  if (!resolution || !isKnownPixelSize(resolution.pixelSize)) {
    return null;
  }
  switch (resolution.source) {
    case "view":
      // Without write access to the view the change is not saved.
      return store.canEditDatasetView
        ? "Set for this image in this collection. Anyone who opens it " +
            "in this collection sees it too."
        : "Set for this image in this window only: you cannot edit this " +
            "image's view, so it is not saved and others do not see it.";
    case "calibration":
      return resolution.collection &&
        !isSamePixelSize(resolution.collection, resolution.pixelSize)
        ? "From this image's file calibration. The collection's pixel " +
            `size (${formatPixelSize(resolution.collection)}) is not used ` +
            "for this image."
        : "From this image's file calibration.";
    case "collection":
      return "From the collection's pixel size.";
  }
  return null;
});

const pixelSizePolicyItems: { title: string; value: TPixelSizePolicy }[] = [
  {
    title: "Only images without a calibration (recommended)",
    value: "calibration",
  },
  {
    title: "All images, overriding their calibration",
    value: "collection",
  },
];

const pixelSizePolicy = computed(
  (): TPixelSizePolicy => store.configuration?.pixelSizePolicy ?? "calibration",
);

function setPixelSizePolicy(policy: TPixelSizePolicy | null) {
  if (policy) {
    store.savePixelSizePolicy(policy);
  }
}

interface IConflictOption {
  id: string;
  label: string;
  requiresConfigurationEdit: boolean;
  apply: () => void;
}

const conflictOptions = computed((): IConflictOption[] => {
  const resolution = pixelSizeResolution.value;
  if (!resolution?.conflict || !resolution.calibration) {
    return [];
  }
  const useEachImageCalibration: IConflictOption = {
    id: "use-calibration",
    label: "Use each image's own calibration",
    requiresConfigurationEdit: true,
    apply: () => setPixelSizePolicy("calibration"),
  };
  switch (resolution.conflict) {
    case "viewOverridesCalibration":
      return [
        {
          id: "remove-override",
          label: `Use the file's ${formatPixelSize(resolution.calibration)}`,
          requiresConfigurationEdit: false,
          apply: useFileCalibration,
        },
      ];
    case "collectionOverridesCalibration":
      return [useEachImageCalibration];
    case "collectionIgnored": {
      const collection = resolution.collection!;
      return [
        useEachImageCalibration,
        {
          id: "collection-for-all",
          label: `Use ${formatPixelSize(collection)} for every image`,
          requiresConfigurationEdit: true,
          apply: () => setPixelSizePolicy("collection"),
        },
        {
          id: "collection-for-me",
          label: `Use ${formatPixelSize(collection)} for this image only`,
          requiresConfigurationEdit: false,
          apply: useCollectionPixelSize,
        },
      ];
    }
  }
  return [];
});

const scaleItems = computed<IScaleItem[]>(() => {
  const items: IScaleItem[] = [];
  items.push({
    text: "Pixel size",
    key: "pixelSize",
    unit: "length",
  });
  items.push({
    text: "Z step",
    key: "zStep",
    unit: "length",
  });
  items.push({
    text: "Time step",
    key: "tStep",
    unit: "time",
  });
  return items;
});

const scalebarColor = computed({
  get: () => store.scalebarColor,
  set: (color: string) => {
    store.setScalebarColor(color);
  },
});

function defaultSaveScale(
  key: keyof IScales,
  scale: IScaleInformation<TUnitLength | TUnitTime>,
) {
  if (props.configurationOnly) {
    store.saveScaleInConfiguration({ itemId: key, scale });
  } else {
    store.saveScalesInView({ itemId: key, scale });
  }
}

// Whether the collection's pixel size overrides this file's calibration,
// so that without a personal setting the collection's is used.
const collectionWinsWithoutOverride = computed(() => {
  const resolution = pixelSizeResolution.value;
  return (
    !resolution?.calibration ||
    (!!resolution.collection && pixelSizePolicy.value === "collection")
  );
});

// A calibrated file only takes the collection's pixel size when the
// collection overrides calibration; saving one that differs sets that
// (store.saveCollectionPixelSize), for every image of the collection.
function savesForEveryImage(key: keyof IScales) {
  const calibration = pixelSizeResolution.value?.calibration;
  return (
    key === "pixelSize" &&
    !!calibration &&
    pixelSizePolicy.value !== "collection" &&
    isKnownPixelSize(scales.value.pixelSize) &&
    !isSamePixelSize(scales.value.pixelSize, calibration)
  );
}

function saveInCollectionLabel(key: keyof IScales) {
  return savesForEveryImage(key)
    ? "Save for every image"
    : "Save in collection";
}

// The view's override is dropped only once the collection holds the value,
// so a failed save does not lose it. Only the override that was saved: not
// one set while the save was pending, nor another dataset's after a switch.
async function saveInCollection(key: keyof IScales) {
  const viewId = store.datasetView?.id;
  const savedOverride = JSON.stringify(store.datasetView?.scales[key]);
  try {
    if (key === "pixelSize") {
      await store.saveCollectionPixelSize({
        pixelSize: scales.value.pixelSize,
        throwOnError: true,
      });
    } else {
      await store.saveScaleInConfiguration({
        itemId: key,
        scale: scales.value[key],
        throwOnError: true,
      });
    }
  } catch {
    // syncConfiguration has already reported the failure.
    return;
  }
  if (
    store.datasetView?.id === viewId &&
    JSON.stringify(store.datasetView?.scales[key]) === savedOverride
  ) {
    revertToCollection(key);
  }
}

function revertToCollection(key: keyof IScales) {
  store.resetScalesInView(key);
}

// Use the file's calibration for this user: dropping the personal setting
// gives it unless the collection overrides calibration, in which case only
// a personal setting of the file's size does.
function useFileCalibration() {
  const calibration = pixelSizeResolution.value?.calibration;
  if (calibration && collectionWinsWithoutOverride.value) {
    store.saveScalesInView({ itemId: "pixelSize", scale: calibration });
  } else {
    revertToCollection("pixelSize");
  }
}

// Use the collection's pixel size for this user: dropping the personal
// setting gives it only when the collection wins over this file's
// calibration; otherwise it takes a personal setting of that size.
function useCollectionPixelSize() {
  const collection = pixelSizeResolution.value?.collection;
  if (collection && !collectionWinsWithoutOverride.value) {
    store.saveScalesInView({ itemId: "pixelSize", scale: collection });
  } else {
    revertToCollection("pixelSize");
  }
}

function canResetFromCollection(key: keyof IScales) {
  if (key !== "pixelSize") {
    return !!viewScales.value[key];
  }
  const resolution = pixelSizeResolution.value;
  if (viewScales.value.pixelSize) {
    return true;
  }
  return (
    !!resolution?.collection &&
    !isSamePixelSize(resolution.collection, resolution.pixelSize)
  );
}

function resetFromCollection(key: keyof IScales) {
  if (key === "pixelSize") {
    useCollectionPixelSize();
  } else {
    revertToCollection(key);
  }
}

function resetFromDataset(key: keyof IScales) {
  const dataset = store.dataset;
  if (!dataset) {
    return;
  }
  if (key === "pixelSize" && pixelSizeResolution.value?.calibration) {
    useFileCalibration();
    return;
  }
  const datasetScales = getDatasetScales(dataset);
  defaultSaveScale(key, datasetScales[key]);
}

function setScaleValueForItem(item: IScaleItem, value: string | number) {
  const newValue = Number(value);
  if (isNaN(newValue)) {
    return;
  }
  defaultSaveScale(item.key, {
    value: newValue,
    unit: scales.value[item.key].unit,
  });
}

function setUnitValueForItem(item: IScaleItem, newUnit: string) {
  if (!newUnit) {
    return;
  }
  const currentScales = scales.value;
  const oldValue = currentScales[item.key].value;
  const oldUnit = currentScales[item.key].unit;
  let newValue: number;
  switch (item.unit) {
    case "length":
      newValue = convertLength(
        oldValue,
        oldUnit as TUnitLength,
        newUnit as TUnitLength,
      );
      break;
    case "time":
      newValue = convertTime(
        oldValue,
        oldUnit as TUnitTime,
        newUnit as TUnitTime,
      );
      break;
  }
  defaultSaveScale(item.key, {
    value: newValue!,
    unit: newUnit as any,
  });
}

function getUnitValues(unit: IScaleItem["unit"]) {
  switch (unit) {
    case "length":
      return unitLengthOptions;
    case "time":
      return unitTimeOptions;
  }
}

defineExpose({
  scales,
  pixelSizeKnown,
  pixelSizeConflictMessage,
  pixelSizeSourceText,
  pixelSizePolicy,
  conflictOptions,
  setPixelSizePolicy,
  scaleItems,
  scalebarColor,
  defaultSaveScale,
  saveInCollection,
  saveInCollectionLabel,
  revertToCollection,
  resetFromCollection,
  canResetFromCollection,
  useFileCalibration,
  useCollectionPixelSize,
  resetFromDataset,
  setScaleValueForItem,
  setUnitValueForItem,
  getUnitValues,
});
</script>

<style lang="scss" scoped>
.small-input {
  flex-grow: 0;
  width: 10em;
}
</style>
