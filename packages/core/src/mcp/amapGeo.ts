/**
 * Adapt Amap MCP tool results to a map view the renderer can draw.
 *
 * The MCP server returns its own trimmed shapes: POI lists carry ids but no
 * coordinates, and direction tools carry step text but no polyline. The REST
 * endpoints behind the same key still return both, so we re-issue the
 * equivalent query here (main process) and backfill the geometry.
 */

import type { MapMarker, MapPayload, MapPoint } from "../types.js";

const REST_BASE = "https://restapi.amap.com/v3";

type Recordish = Record<string, unknown>;

function isRecord(value: unknown): value is Recordish {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The Web 服务 key lives in the configured MCP server URL. */
export function amapKeyFromUrl(raw: string): string | null {
  try {
    return new URL(raw).searchParams.get("key")?.trim() || null;
  } catch {
    return null;
  }
}

export function isAmapTool(remote: string): boolean {
  return /^maps_[a-z_]+$/.test(remote);
}

function point(value: unknown): MapPoint | null {
  if (typeof value !== "string") return null;
  const [a, b] = value.split(",");
  const lng = Number(a?.trim());
  const lat = Number(b?.trim());
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return null;
  return { lng, lat };
}

function appendPolyline(raw: unknown, out: MapPoint[]): void {
  if (typeof raw !== "string") return;
  for (const piece of raw.split(";")) {
    const p = point(piece);
    if (p) out.push(p);
  }
}

function firstText(row: Recordish, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function titleFromAddress(row: Recordish): string | undefined {
  const parts = ["province", "city", "district", "street", "number"]
    .map((key) => row[key])
    .filter((value) => typeof value === "string" && value.trim()) as string[];
  const unique = parts.filter((part, index) => part !== parts[index - 1]);
  return unique.length ? unique.join("") : undefined;
}

async function restGet(
  path: string,
  params: Recordish,
  key: string,
  signal?: AbortSignal,
): Promise<Recordish | null> {
  const url = new URL(`${REST_BASE}/${path}`);
  for (const [name, value] of Object.entries(params)) {
    if (value != null && value !== "") url.searchParams.set(name, String(value));
  }
  url.searchParams.set("key", key);
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (!isRecord(body) || body.status !== "1") return null;
    return body;
  } catch {
    return null;
  }
}

async function searchPois(
  remote: string,
  args: Recordish,
  key: string,
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const path = remote === "maps_text_search" ? "place/text" : "place/around";
  const params =
    remote === "maps_text_search"
      ? { keywords: args.keywords, city: args.city, citylimit: args.citylimit }
      : {
          keywords: args.keywords,
          location: args.location,
          radius: args.radius,
          strategy: args.strategy,
        };
  const body = await restGet(path, params, key, signal);
  const pois = body?.pois;
  const byId = new Map<string, string>();
  if (Array.isArray(pois)) {
    for (const row of pois) {
      if (!isRecord(row)) continue;
      const id = typeof row.id === "string" ? row.id : "";
      const location = typeof row.location === "string" ? row.location : "";
      if (id && location) byId.set(id, location);
    }
  }
  return byId;
}

async function routePath(
  remote: string,
  args: Recordish,
  key: string,
  signal?: AbortSignal,
): Promise<MapPoint[]> {
  const path =
    remote === "maps_direction_driving"
      ? "direction/driving"
      : remote === "maps_direction_walking"
        ? "direction/walking"
        : remote === "maps_direction_bicycling"
          ? "direction/bicycling"
          : "direction/transit/integrated";
  const params =
    path === "direction/transit/integrated"
      ? {
          origin: args.origin,
          destination: args.destination,
          city: args.city,
          cityd: args.cityd,
        }
      : { origin: args.origin, destination: args.destination };
  const body = await restGet(path, params, key, signal);
  const route = body?.route;
  if (!isRecord(route)) return [];

  const points: MapPoint[] = [];
  if (Array.isArray(route.paths)) {
    for (const item of route.paths) {
      if (!isRecord(item) || !Array.isArray(item.steps)) continue;
      for (const step of item.steps) {
        if (isRecord(step)) appendPolyline(step.polyline, points);
      }
    }
  }
  if (Array.isArray(route.transits)) {
    const transit = route.transits.find(isRecord);
    if (transit && Array.isArray(transit.segments)) {
      for (const segment of transit.segments) {
        if (!isRecord(segment)) continue;
        if (isRecord(segment.walking) && Array.isArray(segment.walking.steps)) {
          for (const step of segment.walking.steps) {
            if (isRecord(step)) appendPolyline(step.polyline, points);
          }
        }
        if (isRecord(segment.bus) && Array.isArray(segment.bus.buslines)) {
          for (const line of segment.bus.buslines) {
            if (isRecord(line)) appendPolyline(line.polyline, points);
          }
        }
      }
    }
  }
  return points;
}

function routeEndpoints(data: Recordish): { origin: MapPoint | null; destination: MapPoint | null } {
  const origin = point(data.origin) ?? point(isRecord(data.route) ? data.route.origin : undefined);
  const destination =
    point(data.destination) ?? point(isRecord(data.route) ? data.route.destination : undefined);
  return { origin, destination };
}

async function reverseGeocodeLabel(
  p: MapPoint,
  key: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const body = await restGet("geocode/regeo", { location: `${p.lng},${p.lat}` }, key, signal);
  const regeocode = body?.regeocode;
  if (!isRecord(regeocode)) return undefined;
  const component = regeocode.addressComponent;
  if (!isRecord(component)) return undefined;
  const city = firstText(component, ["city"]) ?? firstText(component, ["province"]);
  const district = firstText(component, ["district"]);
  if (city && district && district !== city) return `${city}${district}`;
  return city ?? district;
}

/** Route endpoints carry no name, so label them by their reverse-geocoded city/district. */
async function routeMarkers(
  data: Recordish,
  key: string | null,
  signal?: AbortSignal,
): Promise<MapMarker[]> {
  const { origin, destination } = routeEndpoints(data);
  const [originLabel, destinationLabel] = await Promise.all([
    origin && key ? reverseGeocodeLabel(origin, key, signal) : Promise.resolve(undefined),
    destination && key ? reverseGeocodeLabel(destination, key, signal) : Promise.resolve(undefined),
  ]);
  const markers: MapMarker[] = [];
  if (origin) markers.push({ ...origin, title: originLabel ?? "起点" });
  if (destination) markers.push({ ...destination, title: destinationLabel ?? "终点" });
  return markers;
}

function personalMap(args: Recordish): MapPayload | null {
  const list = args.lineList;
  if (!Array.isArray(list)) return null;
  const markers: MapMarker[] = [];
  const path: MapPoint[] = [];
  for (const line of list) {
    if (!isRecord(line) || !Array.isArray(line.pointInfoList)) continue;
    for (const row of line.pointInfoList) {
      if (!isRecord(row)) continue;
      const lng = Number(row.lon ?? row.lng);
      const lat = Number(row.lat);
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
      const p = { lng, lat };
      path.push(p);
      const title = typeof row.name === "string" ? row.name.trim() : "";
      markers.push(title ? { ...p, title } : { ...p });
    }
  }
  if (!path.length) return null;
  const title = typeof args.orgName === "string" && args.orgName.trim() ? args.orgName.trim() : "行程";
  return { kind: "route", markers, path, title };
}

export interface AmapGeoOptions {
  remote: string;
  args: Recordish;
  text: string;
  key: string | null;
  signal?: AbortSignal;
}

/** Build a drawable map payload from one Amap MCP tool result. */
export async function buildAmapGeo(opts: AmapGeoOptions): Promise<MapPayload | null> {
  const { remote, args, key, signal } = opts;
  if (!isAmapTool(remote)) return null;

  if (remote === "maps_schema_personal_map") return personalMap(args);

  let data: unknown;
  try {
    data = JSON.parse(opts.text);
  } catch {
    return null;
  }
  if (!isRecord(data)) return null;

  if (remote === "maps_geo") {
    const markers: MapMarker[] = [];
    const results = data.results;
    if (Array.isArray(results)) {
      for (const row of results) {
        if (!isRecord(row)) continue;
        const p = point(row.location);
        if (!p) continue;
        const title = firstText(row, ["formatted_address"]) ?? titleFromAddress(row);
        markers.push(title ? { ...p, title } : { ...p });
      }
    }
    return markers.length ? { kind: "geo", markers } : null;
  }

  if (remote === "maps_search_detail") {
    const p = point(data.location);
    if (!p) return null;
    const title = firstText(data, ["name"]);
    return { kind: "poi", markers: [title ? { ...p, title } : { ...p }] };
  }

  if (remote === "maps_regeocode") {
    const p = point(args.location);
    if (!p) return null;
    const title = titleFromAddress(data);
    return { kind: "geo", markers: [title ? { ...p, title } : { ...p }] };
  }

  if (remote === "maps_text_search" || remote === "maps_around_search") {
    const pois = data.pois;
    if (!Array.isArray(pois) || !key) return null;
    const byId = await searchPois(remote, args, key, signal);
    const markers: MapMarker[] = [];
    for (const row of pois) {
      if (!isRecord(row)) continue;
      const id = typeof row.id === "string" ? row.id : "";
      const location = byId.get(id);
      const p = point(location);
      if (!p) continue;
      const title = firstText(row, ["name"]);
      markers.push(title ? { ...p, title } : { ...p });
    }
    return markers.length ? { kind: "poi", markers } : null;
  }

  if (
    remote === "maps_direction_driving" ||
    remote === "maps_direction_walking" ||
    remote === "maps_direction_bicycling" ||
    remote === "maps_direction_transit_integrated"
  ) {
    const [markers, path] = await Promise.all([
      routeMarkers(data, key, signal),
      key ? routePath(remote, args, key, signal) : Promise.resolve<MapPoint[]>([]),
    ]);
    return markers.length ? { kind: "route", markers, ...(path.length >= 2 ? { path } : {}) } : null;
  }

  return null;
}

/** Combine map payloads produced by several tool calls in one turn. */
export function mergeMapPayloads(a: MapPayload | null, b: MapPayload | null): MapPayload | null {
  if (!a) return b;
  if (!b) return a;
  const markers = [...a.markers];
  for (const marker of b.markers) {
    if (markers.some((m) => m.lng === marker.lng && m.lat === marker.lat && m.title === marker.title)) continue;
    markers.push(marker);
  }
  const path = (a.path?.length ?? 0) >= (b.path?.length ?? 0) ? a.path : b.path;
  return {
    kind: a.kind === "route" || b.kind === "route" ? "route" : a.kind,
    markers,
    ...(path ? { path } : {}),
    ...(a.title ?? b.title ? { title: a.title ?? b.title } : {}),
  };
}
