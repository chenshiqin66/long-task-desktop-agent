import { afterEach, describe, expect, it, vi } from "vitest";
import { amapKeyFromUrl, buildAmapGeo, isAmapTool } from "../src/mcp/amapGeo.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("amap geo adapter", () => {
  it("recognizes amap tools and reads the key from the MCP URL", () => {
    expect(isAmapTool("maps_geo")).toBe(true);
    expect(isAmapTool("maps_direction_driving")).toBe(true);
    expect(isAmapTool("mcp_server_info")).toBe(false);
    expect(amapKeyFromUrl("https://mcp.amap.com/mcp?key=abc123")).toBe("abc123");
    expect(amapKeyFromUrl("not a url")).toBe(null);
  });

  it("parses a maps_geo result into a marker with its address", async () => {
    const geo = await buildAmapGeo({
      remote: "maps_geo",
      args: {},
      text: JSON.stringify({
        results: [{ location: "116.397,39.909", formatted_address: "北京市东城区天安门" }],
      }),
      key: null,
    });
    expect(geo?.kind).toBe("geo");
    expect(geo?.markers).toEqual([
      { lng: 116.397, lat: 39.909, title: "北京市东城区天安门" },
    ]);
  });

  it("names route endpoints by reverse geocoding instead of 起点/终点", async () => {
    const urls: string[] = [];
    const fakeFetch = async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/geocode/regeo")) {
        const district = url.includes("108.94") ? "未央区" : "蓝田县";
        return new Response(
          JSON.stringify({
            status: "1",
            regeocode: { addressComponent: { city: "西安市", district } },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          status: "1",
          route: { paths: [{ steps: [{ polyline: "108.94,34.34;109.1,34.2" }] }] },
        }),
        { status: 200 },
      );
    };
    vi.stubGlobal("fetch", fakeFetch);

    const payload = await buildAmapGeo({
      remote: "maps_direction_driving",
      args: { origin: "108.94,34.34", destination: "109.32,34.15" },
      text: JSON.stringify({
        origin: "108.94,34.34",
        destination: "109.32,34.15",
        paths: [{ path: "" }],
      }),
      key: "test-key",
    });

    expect(payload?.markers.map((m) => m.title)).toEqual(["西安市未央区", "西安市蓝田县"]);
    expect(payload?.path?.length).toBe(2);
    expect(urls.some((url) => url.includes("/geocode/regeo"))).toBe(true);
    expect(urls.some((url) => url.includes("/direction/driving"))).toBe(true);
  });

  it("keeps 起点/终点 when there is no key to reverse geocode with", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("network must not be touched without a key");
    });
    const payload = await buildAmapGeo({
      remote: "maps_direction_driving",
      args: { origin: "108.94,34.34", destination: "109.32,34.15" },
      text: JSON.stringify({ origin: "108.94,34.34", destination: "109.32,34.15" }),
      key: null,
    });
    expect(payload?.markers.map((m) => m.title)).toEqual(["起点", "终点"]);
    expect(payload?.path).toBeUndefined();
  });
});