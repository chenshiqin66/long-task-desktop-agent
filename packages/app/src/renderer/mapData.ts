/** Parse map fences and Amap MCP / REST-shaped results. No DOM. */

export type MapMarker = { lng: number; lat: number; title?: string };
export type MapPoint = { lng: number; lat: number };

export type MapView = {
  center: MapPoint;
  zoom: number;
  markers: MapMarker[];
  path?: MapPoint[];
};

export type ParseMapResult = MapView | { error: string };

/** Mirror of the core map payload. The renderer cannot import @agent/core. */
export interface MapPayload {
  kind: "geo" | "poi" | "route";
  markers: MapMarker[];
  path?: MapPoint[];
  title?: string;
}

export type MapGraphicPlan =
  | { kind: "map"; view: MapView }
  | { kind: "missing-key"; view: MapView; message: string }
  | { kind: "invalid"; message: string };

const MAX_SOURCE = 200_000;
const MAX_MARKERS = 200;
const MAX_PATH = 4000;

export const AMAP_MISSING_KEY_MESSAGE =
  "高德地图底图需要 MCP server URL 里的 key。请在「连接」页确认已配置高德 MCP，对话里的地图仍会列出下面的坐标。";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function finiteCoord(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function validPoint(lng: number, lat: number): boolean {
  return lng >= -180 && lng <= 180 && lat >= -90 && lat <= 90;
}

function pointFromPair(value: unknown): MapPoint | null {
  if (Array.isArray(value) && value.length >= 2) {
    const lng = finiteCoord(value[0]);
    const lat = finiteCoord(value[1]);
    if (lng != null && lat != null && validPoint(lng, lat)) return { lng, lat };
    return null;
  }
  if (typeof value === "string") {
    const parts = value.split(",").map((p) => p.trim());
    if (parts.length >= 2) {
      const lng = finiteCoord(parts[0]);
      const lat = finiteCoord(parts[1]);
      if (lng != null && lat != null && validPoint(lng, lat)) return { lng, lat };
    }
    return null;
  }
  if (!isRecord(value)) return null;
  const lng = finiteCoord(value.lng ?? value.lon ?? value.longitude);
  const lat = finiteCoord(value.lat ?? value.latitude);
  if (lng != null && lat != null && validPoint(lng, lat)) return { lng, lat };
  if (value.location != null) return pointFromPair(value.location);
  return null;
}

function titleOf(value: Record<string, unknown>, fallback?: string): string | undefined {
  for (const key of ["title", "name", "formatted_address", "address", "id"]) {
    const raw = value[key];
    if (typeof raw === "string" && raw.trim()) return raw.trim().slice(0, 80);
  }
  return fallback;
}

function addMarker(markers: MapMarker[], point: MapPoint, title?: string): void {
  if (markers.length >= MAX_MARKERS) return;
  markers.push(title ? { ...point, title } : { ...point });
}

function addPathPoints(path: MapPoint[], raw: unknown): void {
  if (typeof raw === "string") {
    for (const part of raw.split(";")) {
      const pt = pointFromPair(part);
      if (pt && path.length < MAX_PATH) path.push(pt);
    }
    return;
  }
  if (!Array.isArray(raw)) return;
  for (const item of raw) {
    const pt = pointFromPair(item);
    if (pt && path.length < MAX_PATH) path.push(pt);
  }
}

function collectFromObject(obj: Record<string, unknown>, markers: MapMarker[], path: MapPoint[]): void {
  const self = pointFromPair(obj);
  if (self) addMarker(markers, self, titleOf(obj));

  if (Array.isArray(obj.geocodes)) {
    for (const row of obj.geocodes) {
      if (!isRecord(row)) continue;
      const pt = pointFromPair(row);
      if (pt) addMarker(markers, pt, titleOf(row));
    }
  }
  if (Array.isArray(obj.pois)) {
    for (const row of obj.pois) {
      if (!isRecord(row)) continue;
      const pt = pointFromPair(row);
      if (pt) addMarker(markers, pt, titleOf(row));
    }
  }
  if (Array.isArray(obj.markers)) {
    for (const row of obj.markers) {
      const pt = pointFromPair(row);
      if (pt) addMarker(markers, pt, isRecord(row) ? titleOf(row) : undefined);
    }
  }

  if (obj.path != null) addPathPoints(path, obj.path);
  if (obj.polyline != null) addPathPoints(path, obj.polyline);

  if (isRecord(obj.route)) {
    const origin = pointFromPair(obj.route.origin);
    const dest = pointFromPair(obj.route.destination);
    if (origin) addMarker(markers, origin, "起点");
    if (dest) addMarker(markers, dest, "终点");
    const paths = obj.route.paths;
    if (Array.isArray(paths)) {
      for (const item of paths) {
        if (isRecord(item)) {
          if (item.polyline != null) addPathPoints(path, item.polyline);
          if (Array.isArray(item.steps)) {
            for (const step of item.steps) {
              if (isRecord(step) && step.polyline != null) addPathPoints(path, step.polyline);
            }
          }
        }
      }
    }
    if (typeof obj.route.polyline === "string") addPathPoints(path, obj.route.polyline);
  }

  if (isRecord(obj.regeocode)) {
    const pt = pointFromPair(obj.regeocode) ?? pointFromPair(obj);
    if (pt) addMarker(markers, pt, titleOf(obj.regeocode, titleOf(obj)));
  }
}

function boundsCenter(points: MapPoint[]): MapPoint {
  let minLng = points[0]!.lng;
  let maxLng = points[0]!.lng;
  let minLat = points[0]!.lat;
  let maxLat = points[0]!.lat;
  for (const pt of points) {
    if (pt.lng < minLng) minLng = pt.lng;
    if (pt.lng > maxLng) maxLng = pt.lng;
    if (pt.lat < minLat) minLat = pt.lat;
    if (pt.lat > maxLat) maxLat = pt.lat;
  }
  return { lng: (minLng + maxLng) / 2, lat: (minLat + maxLat) / 2 };
}

function clampZoom(value: unknown, fallback: number): number {
  const n = finiteCoord(value);
  if (n == null) return fallback;
  return Math.min(20, Math.max(3, Math.round(n)));
}

/** Parse ```map / ```amap JSON or a typical Amap MCP / REST body. */
export function parseMapSource(source: string): ParseMapResult {
  const raw = source.trim();
  if (!raw) return { error: "缺少地图数据。" };
  if (raw.length > MAX_SOURCE) return { error: "地图数据过大。" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: "地图数据不是合法 JSON。" };
  }
  if (!isRecord(parsed) && !Array.isArray(parsed)) return { error: "地图数据格式无法识别。" };

  const markers: MapMarker[] = [];
  const path: MapPoint[] = [];
  if (Array.isArray(parsed)) {
    for (const row of parsed) {
      const pt = pointFromPair(row);
      if (pt) addMarker(markers, pt, isRecord(row) ? titleOf(row) : undefined);
    }
  } else {
    collectFromObject(parsed, markers, path);
    if (isRecord(parsed.data)) collectFromObject(parsed.data, markers, path);
    if (isRecord(parsed.result)) collectFromObject(parsed.result, markers, path);
  }

  const points = [...markers, ...path];
  if (!points.length) return { error: "没有可用的经纬度。" };

  const center =
    (isRecord(parsed) ? pointFromPair(parsed.center) : null) ?? boundsCenter(points);
  const zoom = clampZoom(isRecord(parsed) ? parsed.zoom : undefined, path.length ? 13 : 15);
  const view: MapView = { center, zoom, markers };
  if (path.length) view.path = path;
  return view;
}

export function mapGraphicPlan(parsed: ParseMapResult, webKey: string | null | undefined): MapGraphicPlan {
  if ("error" in parsed) return { kind: "invalid", message: parsed.error };
  if (!webKey?.trim()) {
    return { kind: "missing-key", view: parsed, message: AMAP_MISSING_KEY_MESSAGE };
  }
  return { kind: "map", view: parsed };
}

/** Turn a structured map payload (already parsed in core) into a drawable view. */
export function mapViewFromPayload(payload: MapPayload): MapView {
  const points: MapPoint[] = [...payload.markers, ...(payload.path ?? [])];
  const center = points.length ? boundsCenter(points) : { lng: 116.397428, lat: 39.90923 };
  const view: MapView = {
    center,
    zoom: payload.path?.length ? 13 : 14,
    markers: payload.markers,
  };
  if (payload.path?.length) view.path = payload.path;
  return view;
}

export function summarizeMapView(view: MapView): string {
  const lines: string[] = [];
  if (view.markers.length) {
    for (const marker of view.markers) {
      const label = marker.title ? `${marker.title} ` : "";
      lines.push(`${label}${marker.lng}, ${marker.lat}`);
    }
  }
  if (view.path?.length) lines.push(`路线 ${view.path.length} 个点`);
  if (!lines.length) lines.push(`${view.center.lng}, ${view.center.lat}`);
  return lines.join("\n");
}

