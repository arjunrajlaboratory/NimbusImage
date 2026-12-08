import { describe, expect, it, vi } from "vitest";

vi.mock("@/store/progress", () => ({ default: {} }));

import GirderAPI from "./GirderAPI";

describe("GirderAPI tileTemplateUrl", () => {
  it("defaults to lossless PNG without JPEG parameters", () => {
    const api = new GirderAPI({
      apiRoot: "http://localhost:8080/api/v1",
    } as any);
    const template = api.tileTemplateUrl(
      { item: "item1", frameIndex: 3 } as any,
      "#ffffff",
      { mode: "absolute", blackPoint: 0, whitePoint: 255 },
      { min: 0, max: 255 } as any,
      null,
      null,
    );

    expect(template).toContain("/tiles/zxy/{z}/{x}/{y}?");
    const params = new URL(template!.replace("{z}/{x}/{y}", "0/0/0"))
      .searchParams;
    expect(params.get("encoding")).toBe("PNG");
    expect(params.get("jpegQuality")).toBeNull();
    expect(params.get("jpegSubsampling")).toBeNull();
    expect(params.get("edge")).toBe("crop");
    expect(params.get("frame")).toBe("3");
    expect(params.get("style")).toBeTruthy();
    expect(params.get("token")).toBeNull();
  });

  it("requests opaque display tiles as q=90 4:4:4 JPEG when encoding is JPEG", () => {
    const api = new GirderAPI({
      apiRoot: "http://localhost:8080/api/v1",
    } as any);
    const template = api.tileTemplateUrl(
      { item: "item1", frameIndex: 3 } as any,
      "#ffffff",
      { mode: "absolute", blackPoint: 0, whitePoint: 255 },
      { min: 0, max: 255 } as any,
      null,
      null,
      null,
      "JPEG",
    );

    expect(template).toContain("/tiles/zxy/{z}/{x}/{y}?");
    const params = new URL(template!.replace("{z}/{x}/{y}", "0/0/0"))
      .searchParams;
    expect(params.get("encoding")).toBe("JPEG");
    expect(params.get("jpegQuality")).toBe("90");
    expect(params.get("jpegSubsampling")).toBe("0");
    expect(params.get("edge")).toBe("crop");
    expect(params.get("frame")).toBe("3");
    expect(params.get("style")).toBeTruthy();
    expect(params.get("token")).toBeNull();
  });

  it("adds an explicit share-link token without changing tile placeholders", () => {
    const api = new GirderAPI({
      apiRoot: "http://localhost:8080/api/v1",
    } as any);
    const pngTemplate = api.tileTemplateUrl(
      { item: "item1", frameIndex: 3 } as any,
      "#ffffff",
      { mode: "absolute", blackPoint: 0, whitePoint: 255 },
      { min: 0, max: 255 } as any,
      null,
      null,
      "share-token",
    );
    const jpegTemplate = api.tileTemplateUrl(
      { item: "item1", frameIndex: 3 } as any,
      "#ffffff",
      { mode: "absolute", blackPoint: 0, whitePoint: 255 },
      { min: 0, max: 255 } as any,
      null,
      null,
      "share-token",
      "JPEG",
    );

    expect(pngTemplate).toContain("/tiles/zxy/{z}/{x}/{y}?");
    const pngParams = new URL(pngTemplate!.replace("{z}/{x}/{y}", "0/0/0"))
      .searchParams;
    expect(pngParams.get("token")).toBe("share-token");
    expect(pngParams.get("encoding")).toBe("PNG");
    expect(pngParams.get("jpegQuality")).toBeNull();
    expect(pngParams.get("jpegSubsampling")).toBeNull();
    expect(pngParams.get("edge")).toBe("crop");

    expect(jpegTemplate).toContain("/tiles/zxy/{z}/{x}/{y}?");
    const jpegParams = new URL(jpegTemplate!.replace("{z}/{x}/{y}", "0/0/0"))
      .searchParams;
    expect(jpegParams.get("token")).toBe("share-token");
    expect(jpegParams.get("encoding")).toBe("JPEG");
    expect(jpegParams.get("jpegQuality")).toBe("90");
    expect(jpegParams.get("jpegSubsampling")).toBe("0");
    expect(jpegParams.get("edge")).toBe("crop");
  });
});
