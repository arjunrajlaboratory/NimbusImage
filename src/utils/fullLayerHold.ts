import { toRaw } from "vue";
import { IGeoJSOsmLayer } from "@/store/model";

// Reference count of active consumers (e.g. snapping screenshots) that require
// a `fullLayer` to stay GeoJS-visible (`layer.visible(true)`) even while
// ImageViewer wants it lazily disabled. Keyed by `toRaw(layer)` so reactive
// proxies from Vuex/props and raw GeoJS layer instances share the same entry.
const fullLayerHoldCounts = new WeakMap<object, number>();
const fullLayerTeardownCallbacks = new WeakMap<object, Set<() => void>>();

function rawLayerKey(layer: IGeoJSOsmLayer): object {
  return toRaw(layer);
}

export function acquireFullLayerHold(layer: IGeoJSOsmLayer): number {
  const key = rawLayerKey(layer);
  const next = (fullLayerHoldCounts.get(key) ?? 0) + 1;
  fullLayerHoldCounts.set(key, next);
  return next;
}

export function releaseFullLayerHold(layer: IGeoJSOsmLayer): number {
  const key = rawLayerKey(layer);
  const next = (fullLayerHoldCounts.get(key) ?? 0) - 1;
  if (next <= 0) {
    fullLayerHoldCounts.delete(key);
    return 0;
  }
  fullLayerHoldCounts.set(key, next);
  return next;
}

export function hasFullLayerHold(layer: IGeoJSOsmLayer): boolean {
  return (fullLayerHoldCounts.get(rawLayerKey(layer)) ?? 0) > 0;
}

export function registerFullLayerTeardown(
  layer: IGeoJSOsmLayer,
  cb: () => void,
): () => void {
  const key = rawLayerKey(layer);
  let callbacks = fullLayerTeardownCallbacks.get(key);
  if (!callbacks) {
    callbacks = new Set();
    fullLayerTeardownCallbacks.set(key, callbacks);
  }
  callbacks.add(cb);
  return () => {
    const current = fullLayerTeardownCallbacks.get(key);
    if (!current) {
      return;
    }
    current.delete(cb);
    if (current.size === 0) {
      fullLayerTeardownCallbacks.delete(key);
    }
  };
}

export function notifyFullLayerTeardown(layer: IGeoJSOsmLayer): void {
  const key = rawLayerKey(layer);
  const callbacks = fullLayerTeardownCallbacks.get(key);
  if (!callbacks) {
    return;
  }
  fullLayerTeardownCallbacks.delete(key);
  Array.from(callbacks).forEach((cb) => cb());
}
