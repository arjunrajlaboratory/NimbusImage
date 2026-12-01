import { afterEach, beforeEach, describe, expect, it } from "vitest";
import geojs from "geojs";

import {
  createImageTileOverlayLayer,
  readDepthBitsNow,
} from "./imageTileOverlayLayer";

/**
 * Real GeoJS with its mock WebGL (DEPTH_BITS = 16), so the tile layer's own
 * depth arithmetic runs. imageTileOverlayLayer.test.ts mocks GeoJS away and
 * covers layer ordering only.
 */
// GeoJS's test helpers, missing from the project's GeoJS type declarations.
const geoUtil = geojs.util as typeof geojs.util & {
  mockWebglRenderer: () => void;
  restoreWebglRenderer: () => void;
};

describe("createImageTileOverlayLayer depth offset", () => {
  let node: HTMLDivElement;
  let map: any;

  beforeEach(() => {
    geoUtil.mockWebglRenderer();
    node = document.createElement("div");
    node.style.width = "800px";
    node.style.height = "600px";
    document.body.appendChild(node);
    const params = geojs.util.pixelCoordinateParams(node, 1024, 1024, 256, 256);
    map = geojs.map(params.map);
  });

  afterEach(() => {
    map.exit();
    node.remove();
    geoUtil.restoreWebglRenderer();
  });

  function overlay() {
    return createImageTileOverlayLayer({
      map,
      annotationLayer: map.createLayer("annotation"),
      sizeX: 1024,
      sizeY: 1024,
      maxLevel: 0,
      tileSize: 256,
      opacity: 0.7,
    }) as any;
  }

  // A level-0 tile whose image has loaded, as the fetch delivers it.
  function loadedTile(layer: any, x: number, y: number) {
    const index = { x, y, level: 0 };
    const tile = layer._getTile(index, index);
    tile._image = new Image(256, 256);
    return tile;
  }

  it("knows the depth buffer size before its first frame renders", () => {
    // GeoJS reads DEPTH_BITS only while rendering a frame; tiles that load
    // before that frame (a single-level image loads all of them at once)
    // were placed with 2^-null = 1 instead of 2^-16.
    const layer = overlay();
    expect(layer.renderer().contextRenderer().m_depthBits).toBe(16);
  });

  it("places a tile drawn before the first frame inside the clip range", () => {
    const layer = overlay();
    layer.drawTile(loadedTile(layer, 0, 0));
    layer.drawTile(loadedTile(layer, 1, 0));
    const quads = layer.features()[0].data();
    expect(quads).toHaveLength(2);
    for (const quad of quads) {
      // Clip-space depth is [-1, 1]: an offset of 2 hid the tile entirely.
      expect(quad.zOffset).toBeGreaterThan(0);
      expect(quad.zOffset).toBeLessThan(1e-3);
    }
  });

  it("gives any tile layer with its own renderer its depth size", () => {
    // The viewer's image layers, annotation overview raster and minimap are
    // plain osm layers with autoshareRenderer false: the same race.
    const params = geojs.util.pixelCoordinateParams(node, 1024, 1024, 256, 256);
    params.layer.autoshareRenderer = false;
    const layer = map.createLayer("osm", params.layer);
    expect(layer.renderer().contextRenderer().m_depthBits).toBeNull();
    readDepthBitsNow(layer);
    expect(layer.renderer().contextRenderer().m_depthBits).toBe(16);
  });
});
