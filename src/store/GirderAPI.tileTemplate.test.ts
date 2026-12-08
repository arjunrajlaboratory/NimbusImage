import { describe, expect, it, vi } from "vitest";

vi.mock("@/store/progress", () => ({ default: {} }));

import GirderAPI from "./GirderAPI";

describe("GirderAPI tileTemplateUrl", () => {
  it("requests opaque display tiles as q=90 4:4:4 JPEG with cropped edges", () => {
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
    const template = api.tileTemplateUrl(
      { item: "item1", frameIndex: 3 } as any,
      "#ffffff",
      { mode: "absolute", blackPoint: 0, whitePoint: 255 },
      { min: 0, max: 255 } as any,
      null,
      null,
      "share-token",
    );

    expect(template).toContain("/tiles/zxy/{z}/{x}/{y}?");
    const params = new URL(template!.replace("{z}/{x}/{y}", "0/0/0"))
      .searchParams;
    expect(params.get("token")).toBe("share-token");
    expect(params.get("encoding")).toBe("JPEG");
    expect(params.get("jpegQuality")).toBe("90");
    expect(params.get("jpegSubsampling")).toBe("0");
    expect(params.get("edge")).toBe("crop");
  });
});
