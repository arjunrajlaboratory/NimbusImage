import { describe, it, expect } from "vitest";
import { reactive } from "vue";
import {
  acquireFullLayerHold,
  releaseFullLayerHold,
  hasFullLayerHold,
} from "./fullLayerHold";
import { IGeoJSOsmLayer } from "@/store/model";

function makeLayer(): IGeoJSOsmLayer {
  return {} as IGeoJSOsmLayer;
}

describe("fullLayerHold", () => {
  it("refcounts overlapping acquire and release calls", () => {
    const layer = makeLayer();

    expect(hasFullLayerHold(layer)).toBe(false);
    expect(acquireFullLayerHold(layer)).toBe(1);
    expect(hasFullLayerHold(layer)).toBe(true);
    expect(acquireFullLayerHold(layer)).toBe(2);
    expect(hasFullLayerHold(layer)).toBe(true);

    expect(releaseFullLayerHold(layer)).toBe(1);
    expect(hasFullLayerHold(layer)).toBe(true);
    expect(releaseFullLayerHold(layer)).toBe(0);
    expect(hasFullLayerHold(layer)).toBe(false);
  });

  it("shares hold state between a raw layer and its Vue reactive proxy", () => {
    const rawLayer = makeLayer();
    const proxiedLayer = reactive(rawLayer) as unknown as IGeoJSOsmLayer;

    expect(acquireFullLayerHold(proxiedLayer)).toBe(1);
    expect(hasFullLayerHold(rawLayer)).toBe(true);
    expect(hasFullLayerHold(proxiedLayer)).toBe(true);

    expect(acquireFullLayerHold(rawLayer)).toBe(2);
    expect(releaseFullLayerHold(proxiedLayer)).toBe(1);
    expect(hasFullLayerHold(rawLayer)).toBe(true);

    expect(releaseFullLayerHold(rawLayer)).toBe(0);
    expect(hasFullLayerHold(proxiedLayer)).toBe(false);
  });

  it("clamps release underflow at 0 so subsequent acquires start cleanly at 1", () => {
    const layer = makeLayer();

    expect(releaseFullLayerHold(layer)).toBe(0);
    expect(releaseFullLayerHold(layer)).toBe(0);
    expect(hasFullLayerHold(layer)).toBe(false);

    expect(acquireFullLayerHold(layer)).toBe(1);
    expect(hasFullLayerHold(layer)).toBe(true);
    expect(releaseFullLayerHold(layer)).toBe(0);
    expect(hasFullLayerHold(layer)).toBe(false);
  });
});
