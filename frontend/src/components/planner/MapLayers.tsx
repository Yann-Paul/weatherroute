import { useEffect, useId, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import type { FeatureCollection, LineString } from "geojson";
import { ChevronRight, Layers, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { findContentLayerBeforeId, useMap } from "@/components/ui/map";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { Slider } from "@/components/ui/slider";
import { useT } from "@/i18n/useT";
import { fetchRoutePois } from "@/api/client";
import {
  RoutePlannerTourHint,
  type RoutePlannerTourStep,
} from "@/components/planner/RoutePlannerTour";
import type {
  ForestGeoJson,
  GpxWeatherPoint,
  MapPoi,
  PoiCategory,
  RoutePlannerPoint,
  WindShelterSample,
} from "@/api/types";

// ─── base map styles ─────────────────────────────────────────────────────────

const OPENTOPOMAP_TILES = [
  "https://a.tile.opentopomap.org/{z}/{x}/{y}.png",
  "https://b.tile.opentopomap.org/{z}/{x}/{y}.png",
  "https://c.tile.opentopomap.org/{z}/{x}/{y}.png",
];
const OPENTOPOMAP_ATTRIBUTION =
  '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, SRTM | © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)';

const TOPO_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    opentopomap: {
      type: "raster",
      tiles: OPENTOPOMAP_TILES,
      tileSize: 256,
      maxzoom: 17,
      attribution: OPENTOPOMAP_ATTRIBUTION,
    },
  },
  layers: [{ id: "opentopomap", type: "raster", source: "opentopomap" }],
};

// Stable object identity — the Map component compares styles by reference.
export const TOPO_STYLES = { light: TOPO_STYLE, dark: TOPO_STYLE };

// CyclOSM highlights cycling infrastructure and long-distance cycle routes
// (EuroVelo, D-Route networks, …) — free tiles, no API key required.
const CYCLOSM_TILES = [
  "https://a.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png",
  "https://b.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png",
  "https://c.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png",
];
const CYCLOSM_ATTRIBUTION =
  '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors | © <a href="https://www.cyclosm.org">CyclOSM</a>';

const CYCLING_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    cyclosm: {
      type: "raster",
      tiles: CYCLOSM_TILES,
      tileSize: 256,
      maxzoom: 20,
      attribution: CYCLOSM_ATTRIBUTION,
    },
  },
  layers: [{ id: "cyclosm", type: "raster", source: "cyclosm" }],
};

export const CYCLING_STYLES = { light: CYCLING_STYLE, dark: CYCLING_STYLE };

// Official OSM standard tiles — road hierarchy (motorway/Bundesstraße down to
// Feldweg/track) is colour- and width-coded, unlike the minimal Carto styles.
const ROADS_TILES = [
  "https://a.tile.openstreetmap.org/{z}/{x}/{y}.png",
  "https://b.tile.openstreetmap.org/{z}/{x}/{y}.png",
  "https://c.tile.openstreetmap.org/{z}/{x}/{y}.png",
];
const ROADS_ATTRIBUTION =
  '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

const ROADS_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    osmStandard: {
      type: "raster",
      tiles: ROADS_TILES,
      tileSize: 256,
      maxzoom: 19,
      attribution: ROADS_ATTRIBUTION,
    },
  },
  layers: [{ id: "osmStandard", type: "raster", source: "osmStandard" }],
};

export const ROADS_STYLES = { light: ROADS_STYLE, dark: ROADS_STYLE };

// ÖPNVKarte (memomaps) highlights public-transport lines and stops — free
// tiles, no API key required.
// memomaps' tile server sends no CORS headers, which breaks MapLibre's WebGL
// texture loading — routed through our backend (same-origin) instead.
const TRANSIT_TILES = ["/api/tiles/oepnv/{z}/{x}/{y}.png"];
const TRANSIT_ATTRIBUTION =
  'Map <a href="https://memomaps.de">memomaps.de</a> CC-BY-SA | © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

const TRANSIT_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    oepnvkarte: {
      type: "raster",
      tiles: TRANSIT_TILES,
      tileSize: 256,
      maxzoom: 18,
      attribution: TRANSIT_ATTRIBUTION,
    },
  },
  layers: [{ id: "oepnvkarte", type: "raster", source: "oepnvkarte" }],
};

export const TRANSIT_STYLES = { light: TRANSIT_STYLE, dark: TRANSIT_STYLE };

// Strava heatmap with each viewer's own Strava login, via the strava:// protocol
// registered below (proxied by api_app.py: /api/tiles/strava/...).
const STRAVA_TILES = ["strava://{z}/{x}/{y}"];
const STRAVA_ATTRIBUTION = '© <a href="https://www.strava.com/maps/global-heatmap">Strava</a>';

export type BaseLayer = "standard" | "topo" | "cycling" | "roads" | "transit";

const BASE_STYLES: Record<Exclude<BaseLayer, "standard">, { light: maplibregl.StyleSpecification; dark: maplibregl.StyleSpecification }> = {
  topo: TOPO_STYLES,
  cycling: CYCLING_STYLES,
  roads: ROADS_STYLES,
  transit: TRANSIT_STYLES,
};

/** Resolves a BaseLayer to the map `styles` prop (undefined = default Carto style). */
export function baseLayerStyles(base: BaseLayer) {
  return base === "standard" ? undefined : BASE_STYLES[base];
}

// ─── map overlays (topo / cycling on top of the active base map) ────────────
//
// Unlike BaseLayer (mutually exclusive, swaps the whole style), these are
// additive raster layers drawn on top of whatever base map is active — same
// pattern as RainRadarLayer, so e.g. cycling infrastructure can be shown
// semi-transparently over the standard or topographic base map at once.

export type TileOverlayKey = "topo" | "cycling" | "roads" | "transit" | "strava";

export type TileOverlayState = { enabled: boolean; opacity: number };

export type MapOverlaysState = Record<TileOverlayKey, TileOverlayState>;

export const DEFAULT_MAP_OVERLAYS: MapOverlaysState = {
  topo: { enabled: false, opacity: 0.6 },
  cycling: { enabled: false, opacity: 0.6 },
  roads: { enabled: false, opacity: 0.6 },
  transit: { enabled: false, opacity: 0.6 },
  strava: { enabled: false, opacity: 0.8 },
};

export function useMapOverlays() {
  const [state, setState] = useState<MapOverlaysState>(() => ({
    ...DEFAULT_MAP_OVERLAYS,
    strava: { ...DEFAULT_MAP_OVERLAYS.strava, enabled: STRAVA_FROM_LINK },
  }));

  function toggle(key: TileOverlayKey) {
    setState((s) => ({ ...s, [key]: { ...s[key], enabled: !s[key].enabled } }));
  }

  function setOpacity(key: TileOverlayKey, opacity: number) {
    setState((s) => ({ ...s, [key]: { ...s[key], opacity } }));
  }

  return { state, toggle, setOpacity };
}

// The viewer's own Strava heatmap cookies, pasted into StravaCookieBox (or filled
// by strava-heatmap-extension/ content.js); the map sends them along with Strava
// tile requests.
const STRAVA_COOKIE_KEY = "stravaHeatmapCookie";
// The only cookies the tile server checks; the login session is never kept.
const STRAVA_COOKIE_NAMES = ["_strava_idcf", "CloudFront-Key-Pair-Id", "CloudFront-Policy", "CloudFront-Signature"];

function readStravaCookie(): string | null {
  try {
    return localStorage.getItem(STRAVA_COOKIE_KEY);
  } catch {
    return null;
  }
}

function saveStravaCookie(cookie: string) {
  localStorage.setItem(STRAVA_COOKIE_KEY, cookie);
  window.dispatchEvent(new Event("strava-heatmap-cookie"));
}

/** Picks the four heatmap cookies out of whatever was pasted: "Copy as cURL"
 * (bash or cmd, Chrome/Edge/Firefox), a raw Cookie header, or rows copied from
 * DevTools' cookie table (name<TAB>value). Everything else, e.g. the login
 * session cookie, is dropped. */
function parseStravaCookies(text: string): { cookie: string | null; missing: string[] } {
  let clean = text.replace(/\^/g, ""); // cmd-style cURL escapes with ^
  try {
    clean = decodeURIComponent(clean); // a pasted phone link (#strava=…)
  } catch {
    // not URL-encoded
  }
  const pairs = STRAVA_COOKIE_NAMES.map((n) => [n, clean.match(new RegExp(`${n}[=\\s]+([\\w.~%+/=-]+)`))?.[1]]);
  const missing = pairs.filter(([, v]) => !v).map(([n]) => n as string);
  return { cookie: missing.length ? null : pairs.map(([n, v]) => `${n}=${v}`).join("; "), missing };
}

/** Expiry from the CloudFront-Policy cookie (base64 JSON, CloudFront's -_~ alphabet). */
function stravaCookieExpiry(cookie: string): Date | null {
  const policy = cookie.match(/CloudFront-Policy=([^;\s]+)/)?.[1];
  if (!policy) return null;
  try {
    const json = JSON.parse(atob(policy.replace(/-/g, "+").replace(/_/g, "=").replace(/~/g, "/")));
    const t = json.Statement?.[0]?.Condition?.DateLessThan?.["AWS:EpochTime"];
    return typeof t === "number" ? new Date(t * 1000) : null;
  } catch {
    return null;
  }
}

/** Link that carries the cookies to another device (phones have no DevTools).
 * They sit in the #fragment, which browsers never send to the server. */
function stravaPhoneLink(cookie: string) {
  return `${window.location.origin}${window.location.pathname}#strava=${encodeURIComponent(cookie)}`;
}

/** Opened via stravaPhoneLink: store the cookies, clear the hash, and switch the
 * layer on (useMapOverlays). Runs once at import. */
const STRAVA_FROM_LINK = (() => {
  const m = window.location.hash.match(/^#strava=(.+)$/);
  if (!m) return false;
  history.replaceState(null, "", window.location.pathname + window.location.search);
  const { cookie } = parseStravaCookies(m[1]);
  if (cookie) saveStravaCookie(cookie);
  return cookie !== null;
})();

// Touch-only devices: no DevTools, so StravaCookieBox shows the phone guide.
const IS_PHONE = window.matchMedia("(pointer: coarse)").matches;

// sqrt lifts the many faint paths (Strava's median intensity is ~40/255).
const HEAT_LUT = Array.from({ length: 256 }, (_, v) => Math.round(255 * Math.sqrt(v / 255)));

/** strava://z/x/y: fetches the grayscale tile from our own proxy (with the
 * viewer's cookies, never sent anywhere else) and tints it here, dark->bright red
 * (#c40000->#ff3b3b) with intensity as alpha, so it reads on light and dark maps.
 * Tinting in the browser (~1 ms) instead of on the server keeps Render's
 * 0.1-CPU free instance from throttling every zoom. */
maplibregl.addProtocol("strava", async ({ url }, abortController) => {
  const cookie = readStravaCookie();
  const resp = await fetch(`/api/tiles/strava/${url.slice("strava://".length)}.png`, {
    headers: cookie ? { "X-Strava-Cookie": cookie } : {},
    signal: abortController.signal,
  });
  if (!resp.ok) throw new Error(`Strava tile ${resp.status}`);
  const gray = await createImageBitmap(await resp.blob());
  const ctx = new OffscreenCanvas(gray.width, gray.height).getContext("2d")!;
  ctx.drawImage(gray, 0, 0);
  const img = ctx.getImageData(0, 0, gray.width, gray.height);
  const p = img.data;
  for (let i = 0; i < p.length; i += 4) {
    const h = HEAT_LUT[p[i]];
    const lift = Math.round((59 * h) / 255);
    p[i] = 196 + lift;
    p[i + 1] = lift;
    p[i + 2] = lift;
    p[i + 3] = h;
  }
  return { data: await createImageBitmap(img) };
});

/** The viewer's stored Strava cookies; updates when they are pasted or renewed. */
function useStravaCookie() {
  const [cookie, setCookie] = useState(readStravaCookie);
  useEffect(() => {
    const update = () => setCookie(readStravaCookie());
    window.addEventListener("strava-heatmap-cookie", update);
    return () => window.removeEventListener("strava-heatmap-cookie", update);
  }, []);
  return cookie;
}

/** Below the Strava layer toggle: status line while the cookies are valid,
 * otherwise a short guide plus a paste field that saves as soon as all four
 * cookies are found. */
function StravaCookieBox() {
  const s = useT().routePlanner.layers.strava;
  const cookie = useStravaCookie();
  const [editing, setEditing] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const [now] = useState(Date.now); // fresh on every menu open (box remounts)
  const expiry = cookie ? stravaCookieExpiry(cookie) : null;
  const expired = expiry !== null && expiry.getTime() < now;

  if (cookie && !expired && !editing) {
    return (
      <p className="pl-6 text-[10px] text-muted-foreground">
        {expiry ? s.validUntil(expiry.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })) : s.saved}{" "}
        <button type="button" className="underline hover:text-foreground" onClick={() => setEditing(true)}>
          {s.renew}
        </button>
        {!IS_PHONE && (
          <>
            {" · "}
            <button
              type="button"
              className="underline hover:text-foreground"
              onClick={() =>
                navigator.clipboard
                  .writeText(stravaPhoneLink(cookie))
                  .then(() => toast.success(s.linkCopied), () => toast.error(s.linkFailed))
              }
            >
              {s.phoneLink}
            </button>
          </>
        )}
      </p>
    );
  }

  function onInput(text: string) {
    const parsed = parseStravaCookies(text);
    if (parsed.cookie) {
      saveStravaCookie(parsed.cookie);
      setEditing(false);
      setMissing([]);
      toast.success(s.saved);
    } else {
      setMissing(text.trim() ? parsed.missing : []);
    }
  }

  return (
    <div className="ml-6 space-y-1.5 rounded-md bg-muted/60 p-2 text-[11px] leading-snug">
      <p className="font-medium">{expired ? s.expired : s.setupTitle}</p>
      {IS_PHONE ? (
        <ol className="list-decimal space-y-0.5 pl-4 text-muted-foreground">
          <li>{s.phoneStep1}</li>
          <li>{s.phoneStep2}</li>
          <li>{s.phoneStep3}</li>
        </ol>
      ) : (
      <ol className="list-decimal space-y-0.5 pl-4 text-muted-foreground">
        <li>
          <a href="https://www.strava.com/maps/global-heatmap" target="_blank" rel="noreferrer" className="text-primary underline">
            {s.step1}
          </a>
        </li>
        <li>{s.step2}</li>
        <li>{s.step3}</li>
        <li>{s.step4}</li>
      </ol>
      )}
      <textarea
        rows={2}
        spellCheck={false}
        placeholder={s.placeholder}
        onChange={(e) => onInput(e.target.value)}
        className="w-full resize-none rounded border border-input bg-background p-1 font-mono text-[10px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      {missing.length > 0 && <p className="text-destructive">{s.missing(missing.join(", "))}</p>}
      <p className="text-[10px] text-muted-foreground">{s.privacy}</p>
    </div>
  );
}

// Thematic groups for the layer menu; group and category order also defines
// the menu row order.
export const POI_GROUPS = [
  { id: "supplies", categories: ["water", "supermarket", "food", "bakery", "cafe", "bike_cafe"] },
  {
    id: "rest",
    categories: [
      "shelter",
      "picnic",
      "toilets",
      "shower",
      "rest_stop",
      "camping",
      "accommodation",
      "hostel",
      "hotel",
    ],
  },
  { id: "services", categories: ["fuel", "atm", "pharmacy", "bike_repair", "bike_tube", "train"] },
  {
    id: "shops",
    categories: ["hardware_store", "decathlon", "outdoor_shop", "fishing_shop", "bike_brand_shop"],
  },
  { id: "sights", categories: ["park", "beach", "attraction", "pass", "cemetery"] },
] as const satisfies readonly { id: string; categories: readonly PoiCategory[] }[];

export type PoiGroupId = (typeof POI_GROUPS)[number]["id"];

export const POI_CATEGORIES: readonly PoiCategory[] = POI_GROUPS.flatMap(
  (g) => g.categories
);

export type OverlayState = Record<PoiCategory, boolean> & {
  forest: boolean;
  wind: boolean;
};

export const NO_OVERLAYS: OverlayState = {
  ...(Object.fromEntries(POI_CATEGORIES.map((c) => [c, false])) as Record<PoiCategory, boolean>),
  forest: false,
  wind: false,
};

export const POI_COLORS: Record<PoiCategory, string> = {
  shelter: "#8b5cf6",
  picnic: "#f97316",
  water: "#0ea5e9",
  toilets: "#64748b",
  shower: "#06b6d4",
  rest_stop: "#0369a1",
  fuel: "#ef4444",
  supermarket: "#eab308",
  food: "#ec4899",
  bakery: "#a16207",
  cafe: "#14b8a6",
  camping: "#84cc16",
  atm: "#10b981",
  pharmacy: "#e11d48",
  bike_repair: "#3b82f6",
  bike_tube: "#1e40af",
  train: "#6366f1",
  park: "#22c55e",
  beach: "#fbbf24",
  attraction: "#d946ef",
  pass: "#78716c",
  cemetery: "#71717a",
  accommodation: "#f43f5e",
  hostel: "#c084fc",
  hotel: "#7e22ce",
  hardware_store: "#92400e",
  decathlon: "#0284c7",
  outdoor_shop: "#4d7c0f",
  fishing_shop: "#0e7490",
  bike_cafe: "#0f766e",
  bike_brand_shop: "#1d4ed8",
};

// ─── helpers ─────────────────────────────────────────────────────────────────

/** Thin a polyline to at most maxPoints (keeps endpoints) — used to keep
 * request payloads for the corridor queries small. */
export function simplifyPoints(points: RoutePlannerPoint[], maxPoints = 60): RoutePlannerPoint[] {
  if (points.length <= maxPoints) return points;
  const step = (points.length - 1) / (maxPoints - 1);
  return Array.from({ length: maxPoints }, (_, i) => points[Math.round(i * step)]);
}

function emptyPoiMap(): Record<PoiCategory, MapPoi[]> {
  return POI_CATEGORIES.reduce((acc, c) => {
    acc[c] = [];
    return acc;
  }, {} as Record<PoiCategory, MapPoi[]>);
}

function poiKey(p: MapPoi): string {
  return `${p.lat},${p.lon},${p.category}`;
}

/** Union of two POI lists for the same category, deduped by coordinates —
 * used so a re-fetch only ever adds markers, never drops ones already
 * shown (Overpass result order/caps aren't guaranteed stable across
 * queries, and a route edit shouldn't blank the layer while it reloads). */
function mergePois(existing: MapPoi[], fetched: MapPoi[]): MapPoi[] {
  const seen = new Set(existing.map(poiKey));
  const added = fetched.filter((p) => !seen.has(poiKey(p)));
  return [...existing, ...added];
}

const DEG_TO_M = 111_320; // good enough at the few-km corridor widths POIs are searched in

function pointToSegmentM(lat: number, lon: number, a: RoutePlannerPoint, b: RoutePlannerPoint): number {
  const kx = Math.cos((lat * Math.PI) / 180);
  const ax = a.lon * kx, ay = a.lat;
  const bx = b.lon * kx, by = b.lat;
  const px = lon * kx, py = lat;
  const dx = bx - ax, dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx, cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy) * DEG_TO_M;
}

/** Distance in meters from a point to a (thinned) route polyline — mirrors
 * the backend's _point_to_polyline_m so the frontend can re-decide POI
 * visibility instantly on a route/radius change, without waiting on a
 * fresh API call. */
function distanceToRouteM(poi: { lat: number; lon: number }, route: RoutePlannerPoint[]): number {
  if (route.length === 0) return Infinity;
  if (route.length === 1) return pointToSegmentM(poi.lat, poi.lon, route[0], route[0]);
  let best = Infinity;
  for (let i = 0; i < route.length - 1; i++) {
    best = Math.min(best, pointToSegmentM(poi.lat, poi.lon, route[i], route[i + 1]));
  }
  return best;
}

/**
 * Fetches only the POI categories currently enabled, incrementally — turning
 * on one more category fetches just that category instead of re-running one
 * giant all-categories Overpass query.
 *
 * Every POI carries a `distanceM` (from the backend, see _point_to_polyline_m
 * in api_app.py) that is never shown in the UI but drives visibility:
 * `poisByCategory` is just the cached set filtered by `distanceM <= radiusM`,
 * so moving the radius slider — in either direction — never needs a request,
 * it only ever changes which of the already-fetched markers pass the filter.
 * Growing the radius past what's been fetched does still need a request for
 * the newly-reachable ring, whose result is merged into the cache (never
 * replaces it, for the same "don't blank existing markers" reason as above).
 *
 * When the route itself changes, every cached POI's distance is instead
 * re-measured against the new route right away (client-side, no request),
 * so visibility can be re-decided immediately — a small route tweak doesn't
 * have to wait on a round trip just to keep showing the same markers. That
 * recompute also throws out anything now farther than the radius could ever
 * reach. A background refetch of the enabled categories still follows, to
 * pick up POIs newly in range that were never fetched before and to correct
 * the client-side distance estimate with the backend's exact one.
 *
 * Each category is fetched as its own independent API/Overpass call (never
 * bundled with other categories into one query), even when several
 * categories become "missing" at once (e.g. after a route edit with
 * multiple layers enabled) — a category's markers can then appear as soon
 * as its own request resolves instead of waiting on the slowest one in a
 * shared batch. Trade-off: outbound Overpass calls are serialized
 * server-side to respect the public instance's rate limit, so enabling N
 * categories at once takes roughly N times as long in total as the
 * previous single combined query did.
 */
export const DEFAULT_POI_RADIUS_M = 2000;
export const POI_RADIUS_MIN_M = 250;
export const POI_RADIUS_MAX_M = 10000;

export function usePoiOverlay(
  points: RoutePlannerPoint[],
  overlays: OverlayState,
  radiusM: number = DEFAULT_POI_RADIUS_M,
  initial?: MapPoi[]
): { poisByCategory: Record<PoiCategory, MapPoi[]>; poisLoading: boolean } {
  const t = useT();
  const [poisRaw, setPoisRaw] = useState<Record<PoiCategory, MapPoi[]>>(() => {
    if (!initial?.length) return emptyPoiMap();
    const seeded = emptyPoiMap();
    for (const poi of initial) seeded[poi.category] = [...seeded[poi.category], poi];
    return seeded;
  });
  const [poisLoading, setPoisLoading] = useState(false);
  // Radius each category was last fetched at; a category only needs a
  // refetch once the requested radius exceeds it (or the route changed).
  const fetchedRadiusRef = useRef<Record<string, number>>(
    Object.fromEntries((initial ?? []).map((p) => [p.category, radiusM]))
  );
  const routeSigRef = useRef<string | null>(
    initial?.length && points.length > 1 ? JSON.stringify(simplifyPoints(points)) : null
  );

  const enabledCategories = POI_CATEGORIES.filter((c) => overlays[c]);
  const enabledKey = enabledCategories.join(",");
  const routeSig = points.length > 1 ? JSON.stringify(simplifyPoints(points)) : null;

  // Route changed: re-measure cached POIs against it instantly, and mark
  // every category as needing a background refetch (handled below).
  useEffect(() => {
    if (!routeSig || routeSig === routeSigRef.current) return;
    routeSigRef.current = routeSig;
    const route = simplifyPoints(points);
    fetchedRadiusRef.current = {};
    setPoisRaw((prev) => {
      const next = emptyPoiMap();
      for (const cat of POI_CATEGORIES) {
        next[cat] = prev[cat]
          .map((p) => ({ ...p, distanceM: distanceToRouteM(p, route) }))
          .filter((p) => (p.distanceM ?? 0) <= POI_RADIUS_MAX_M);
      }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeSig]);

  useEffect(() => {
    if (!routeSig || enabledCategories.length === 0) return;

    const missing = enabledCategories.filter(
      (c) => (fetchedRadiusRef.current[c] ?? -1) < radiusM
    );
    if (missing.length === 0) return;

    const controller = new AbortController();
    let cancelled = false;
    const handle = setTimeout(() => {
      const simplified = simplifyPoints(points);
      let inFlight = missing.length;
      setPoisLoading(true);
      for (const category of missing) {
        fetchRoutePois(simplified, [category], radiusM, controller.signal)
          .then((result) => {
            if (cancelled) return;
            fetchedRadiusRef.current[category] = radiusM;
            setPoisRaw((prev) => ({ ...prev, [category]: mergePois(prev[category], result) }));
          })
          .catch(() => {
            if (!cancelled) toast.error(t.routePlanner.layers.poiError);
          })
          .finally(() => {
            inFlight -= 1;
            if (!cancelled && inFlight === 0) setPoisLoading(false);
          });
      }
    }, 500);

    return () => {
      cancelled = true;
      clearTimeout(handle);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeSig, radiusM, enabledKey]);

  const poisByCategory = useMemo(() => {
    const visible = emptyPoiMap();
    for (const cat of POI_CATEGORIES) {
      visible[cat] = poisRaw[cat].filter((p) => (p.distanceM ?? 0) <= radiusM);
    }
    return visible;
  }, [poisRaw, radiusM]);

  return { poisByCategory, poisLoading };
}

// ─── wind exposure ───────────────────────────────────────────────────────────

export const WIND_COLORS = {
  low: "#22c55e",
  medium: "#f59e0b",
  high: "#ef4444",
} as const;

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLon = (lon2 - lon1) * toRad;
  const y = Math.sin(dLon) * Math.cos(lat2 * toRad);
  const x =
    Math.cos(lat1 * toRad) * Math.sin(lat2 * toRad) -
    Math.sin(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.cos(dLon);
  return (Math.atan2(y, x) * 180) / Math.PI;
}

/**
 * Combine landcover shelter samples with the wind forecast into colored route
 * segments. Per segment: effective wind = wind speed × direction factor
 * (headwind worst, tailwind best) × shelter factor (forest/built-up damps
 * the wind). Consecutive segments of the same level are merged.
 */
export function buildWindSegments(
  samples: WindShelterSample[],
  weatherPoints: GpxWeatherPoint[]
): FeatureCollection<LineString, { color: string }> {
  const wps = weatherPoints
    .filter((p) => p.wspd != null && p.wdir != null)
    .sort((a, b) => a.km - b.km);
  const features: { coords: [number, number][]; color: string }[] = [];
  if (samples.length < 2 || wps.length === 0) {
    return { type: "FeatureCollection", features: [] };
  }

  let wpIdx = 0;
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const midKm = (a.km + b.km) / 2;
    while (
      wpIdx < wps.length - 1 &&
      Math.abs(wps[wpIdx + 1].km - midKm) <= Math.abs(wps[wpIdx].km - midKm)
    ) {
      wpIdx++;
    }
    const wspd = wps[wpIdx].wspd as number;
    const wdir = wps[wpIdx].wdir as number;

    // wdir is the direction the wind comes FROM; rel = 0 → headwind,
    // rel = 180 → tailwind. Factor: headwind 1.0, crosswind 0.55, tailwind 0.1.
    const bearing = bearingDeg(a.lat, a.lon, b.lat, b.lon);
    const rel = Math.abs(((wdir - bearing + 540) % 360) - 180);
    const dirFactor = 0.55 + 0.45 * Math.cos((rel * Math.PI) / 180);
    const shelterFactor = a.sheltered && b.sheltered ? 0.25 : a.sheltered || b.sheltered ? 0.6 : 1;
    const effective = wspd * dirFactor * shelterFactor;

    const color =
      effective < 8 ? WIND_COLORS.low : effective < 16 ? WIND_COLORS.medium : WIND_COLORS.high;

    const last = features[features.length - 1];
    if (last && last.color === color) {
      last.coords.push([b.lon, b.lat]);
    } else {
      features.push({ coords: [[a.lon, a.lat], [b.lon, b.lat]], color });
    }
  }

  return {
    type: "FeatureCollection",
    features: features.map((f) => ({
      type: "Feature",
      properties: { color: f.color },
      geometry: { type: "LineString", coordinates: f.coords },
    })),
  };
}

// ─── layers menu (floating map control) ──────────────────────────────────────

export function LayersMenu({
  base,
  onBaseChange,
  mapOverlays,
  onToggleMapOverlay,
  onMapOverlayOpacityChange,
  overlays,
  onToggleOverlay,
  routeReady,
  windReady,
  poisLoading,
  shelterLoading,
  poiRadiusM,
  onPoiRadiusChange,
  tourStep,
  onTourNext,
  onTourBack,
  onTourSkip,
}: {
  base: BaseLayer;
  onBaseChange: (b: BaseLayer) => void;
  mapOverlays: MapOverlaysState;
  onToggleMapOverlay: (key: TileOverlayKey) => void;
  onMapOverlayOpacityChange: (key: TileOverlayKey, opacity: number) => void;
  overlays: OverlayState;
  onToggleOverlay: (key: keyof OverlayState) => void;
  /** Overlays need a computed route — disabled until one exists. */
  routeReady: boolean;
  /** Wind exposure additionally needs weather data. */
  windReady: boolean;
  poisLoading: boolean;
  shelterLoading: boolean;
  /** POI search radius around the route, in meters. */
  poiRadiusM: number;
  onPoiRadiusChange: (m: number) => void;
  tourStep?: RoutePlannerTourStep | null;
  onTourNext?: () => void;
  onTourBack?: () => void;
  onTourSkip?: () => void;
}) {
  const t = useT();
  const ly = t.routePlanner.layers;
  const [popoverOpen, setPopoverOpen] = useState(false);
  const tourPoisActive = tourStep === "pois";

  useEffect(() => {
    if (tourStep !== undefined && !tourPoisActive) setPopoverOpen(false);
  }, [tourStep, tourPoisActive]);
  // Groups with an active overlay start expanded; the rest stay collapsed.
  const [openGroups, setOpenGroups] = useState<Record<PoiGroupId, boolean>>(
    () =>
      Object.fromEntries(
        POI_GROUPS.map((g) => [g.id, g.categories.some((c) => overlays[c])])
      ) as Record<PoiGroupId, boolean>
  );

  function baseButton(value: BaseLayer, label: string) {
    return (
      <button
        type="button"
        onClick={() => onBaseChange(value)}
        className={[
          "flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
          base === value
            ? "bg-primary text-primary-foreground"
            : "bg-muted text-muted-foreground hover:text-foreground",
        ].join(" ")}
      >
        {label}
      </button>
    );
  }

  function mapOverlayRow(key: TileOverlayKey, label: string) {
    const id = `map-overlay-${key}`;
    const state = mapOverlays[key];
    return (
      <div key={key} className="space-y-1.5">
        <div className="flex items-center gap-2">
          <Checkbox
            id={id}
            checked={state.enabled}
            onCheckedChange={() => onToggleMapOverlay(key)}
          />
          <label htmlFor={id} className="flex-1 cursor-pointer select-none text-xs">
            {label}
          </label>
        </div>
        {state.enabled && (
          <div className="flex items-center gap-2 pl-6">
            <span className="shrink-0 text-[10px] text-muted-foreground">{ly.opacity}</span>
            <Slider
              min={0.1}
              max={1}
              step={0.05}
              value={[state.opacity]}
              onValueChange={([v]) => onMapOverlayOpacityChange(key, v)}
              className="min-w-0 flex-1"
            />
          </div>
        )}
      </div>
    );
  }

  function overlayRow(
    key: keyof OverlayState,
    label: string,
    opts?: { dot?: string; disabled?: boolean; loading?: boolean }
  ) {
    const id = `layer-${key}`;
    return (
      <div key={key} className="flex items-center gap-2">
        <Checkbox
          id={id}
          checked={overlays[key]}
          disabled={opts?.disabled}
          onCheckedChange={() => onToggleOverlay(key)}
        />
        {opts?.dot && (
          <span
            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: opts.dot }}
          />
        )}
        <label
          htmlFor={id}
          className={[
            "flex-1 cursor-pointer select-none text-xs",
            opts?.disabled ? "text-muted-foreground/60" : "",
          ].join(" ")}
        >
          {label}
        </label>
        {opts?.loading && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
      </div>
    );
  }

  return (
    <Popover
      open={tourPoisActive ? true : tourStep === undefined ? undefined : popoverOpen}
      onOpenChange={(open) => {
        setPopoverOpen(open);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ly.button}
          className={[
            "flex h-10 w-10 items-center justify-center rounded-xl border bg-card/95 text-foreground shadow-lg backdrop-blur-sm transition-colors hover:bg-muted",
            tourStep === "layers" || tourPoisActive
              ? "ring-2 ring-primary ring-offset-2"
              : "",
          ].join(" ")}
        >
          <Layers className="h-5 w-5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="z-[90] max-h-[min(70vh,560px)] w-60 overflow-y-auto p-3"
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-muted-foreground">{ly.baseHeading}</p>
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted/50 p-1">
              {baseButton("standard", ly.baseStandard)}
              {baseButton("topo", ly.baseTopo)}
              {baseButton("cycling", ly.baseCycling)}
              {baseButton("roads", ly.baseRoads)}
              {baseButton("transit", ly.baseTransit)}
            </div>
          </div>

          <div className="h-px bg-border" />

          <div className="space-y-2">
            <p className="text-xs font-semibold text-muted-foreground">{ly.mapOverlaysHeading}</p>
            {mapOverlayRow("topo", ly.baseTopo)}
            {mapOverlayRow("cycling", ly.baseCycling)}
            {mapOverlayRow("roads", ly.baseRoads)}
            {mapOverlayRow("transit", ly.baseTransit)}
            {mapOverlayRow("strava", ly.stravaHeatmap)}
            {mapOverlays.strava.enabled && <StravaCookieBox />}
          </div>

          <div className="h-px bg-border" />

          <div
            className={[
              "space-y-2",
              tourPoisActive ? "rounded-lg ring-2 ring-primary/60 ring-offset-2" : "",
            ].join(" ")}
          >
            <p className="text-xs font-semibold text-muted-foreground">{ly.overlaysHeading}</p>
            {tourPoisActive && onTourNext && onTourBack && onTourSkip && (
              <RoutePlannerTourHint
                step="pois"
                onNext={onTourNext}
                onBack={onTourBack}
                onSkip={onTourSkip}
              />
            )}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>{ly.poiRadius}</span>
                <span className="font-medium text-foreground">{poiRadiusM} m</span>
              </div>
              <Slider
                min={POI_RADIUS_MIN_M}
                max={POI_RADIUS_MAX_M}
                step={250}
                value={[poiRadiusM]}
                onValueChange={([v]) => onPoiRadiusChange(v)}
                className="min-w-0"
              />
            </div>
            {POI_GROUPS.map((group) => {
              const activeCount = group.categories.filter((c) => overlays[c]).length;
              const open = openGroups[group.id];
              return (
                <div key={group.id} className="space-y-2">
                  <button
                    type="button"
                    onClick={() =>
                      setOpenGroups((s) => ({ ...s, [group.id]: !s[group.id] }))
                    }
                    className="flex w-full items-center gap-1.5 text-xs font-medium transition-colors hover:text-foreground"
                  >
                    <ChevronRight
                      className={[
                        "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
                        open ? "rotate-90" : "",
                      ].join(" ")}
                    />
                    <span className="flex-1 text-left">{ly.groups[group.id]}</span>
                    {!open && activeCount > 0 && poisLoading && (
                      <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                    )}
                    {activeCount > 0 && (
                      <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-primary">
                        {activeCount}
                      </span>
                    )}
                  </button>
                  {open && (
                    <div className="space-y-2 pl-5">
                      {group.categories.map((cat) =>
                        overlayRow(cat, ly[cat], {
                          dot: POI_COLORS[cat],
                          disabled: !routeReady,
                          loading: overlays[cat] && poisLoading,
                        })
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {overlayRow("forest", ly.forest, {
              dot: "#16a34a",
              disabled: !routeReady,
              loading: overlays.forest && shelterLoading,
            })}
            {overlayRow("wind", ly.wind, {
              disabled: !routeReady,
              loading: overlays.wind && (shelterLoading || !windReady),
            })}
            {!routeReady && (
              <p className="text-[11px] leading-snug text-muted-foreground">{ly.needRoute}</p>
            )}
            {routeReady && overlays.wind && !windReady && (
              <p className="text-[11px] leading-snug text-muted-foreground">{ly.windNeedsWeather}</p>
            )}
          </div>

          {overlays.wind && windReady && (
            <>
              <div className="h-px bg-border" />
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-muted-foreground">{ly.windLegend}</p>
                {(
                  [
                    [WIND_COLORS.low, ly.windLegendLow],
                    [WIND_COLORS.medium, ly.windLegendMed],
                    [WIND_COLORS.high, ly.windLegendHigh],
                  ] as const
                ).map(([color, label]) => (
                  <div key={color} className="flex items-center gap-2">
                    <span
                      className="inline-block h-1 w-6 shrink-0 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                    <span className="text-xs">{label}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ─── map layer components (must live inside <Map>) ──────────────────────────

/** Generic additive raster tile layer with adjustable opacity — the shared
 * implementation behind TopoOverlayLayer/CyclingOverlayLayer (mirrors
 * RainRadarLayer's addSource/addLayer/cleanup pattern). */
function TileOverlayLayer({
  id,
  tiles,
  maxzoom,
  attribution,
  opacity,
}: {
  id: string;
  tiles: string[];
  maxzoom: number;
  attribution: string;
  opacity: number;
}) {
  const { map, isLoaded } = useMap();
  const sourceId = `${id}-source`;
  const layerId = `${id}-layer`;

  useEffect(() => {
    if (!map || !isLoaded) return;

    map.addSource(sourceId, {
      type: "raster",
      tiles,
      tileSize: 256,
      maxzoom,
      attribution,
    });
    // Insert below the route/POI/wind/forest layers (if already present) so
    // toggling this overlay on never hides the route underneath it.
    map.addLayer(
      {
        id: layerId,
        type: "raster",
        source: sourceId,
        paint: { "raster-opacity": opacity },
      },
      findContentLayerBeforeId(map)
    );

    return () => {
      try {
        if (map.getLayer(layerId)) map.removeLayer(layerId);
        if (map.getSource(sourceId)) map.removeSource(sourceId);
      } catch {
        // map may already be destroyed
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, isLoaded]);

  useEffect(() => {
    if (!map || !map.getLayer(layerId)) return;
    map.setPaintProperty(layerId, "raster-opacity", opacity);
  }, [map, layerId, opacity]);

  return null;
}

/** Topographic relief (OpenTopoMap) overlaid semi-transparently on top of
 * whichever base map is currently active. */
export function TopoOverlayLayer({ opacity }: { opacity: number }) {
  return (
    <TileOverlayLayer
      id="topo-overlay"
      tiles={OPENTOPOMAP_TILES}
      maxzoom={17}
      attribution={OPENTOPOMAP_ATTRIBUTION}
      opacity={opacity}
    />
  );
}

/** Cycling infrastructure (CyclOSM) overlaid semi-transparently on top of
 * whichever base map is currently active. */
export function CyclingOverlayLayer({ opacity }: { opacity: number }) {
  return (
    <TileOverlayLayer
      id="cycling-overlay"
      tiles={CYCLOSM_TILES}
      maxzoom={20}
      attribution={CYCLOSM_ATTRIBUTION}
      opacity={opacity}
    />
  );
}

/** OSM standard road rendering overlaid semi-transparently on top of
 * whichever base map is currently active. */
export function RoadsOverlayLayer({ opacity }: { opacity: number }) {
  return (
    <TileOverlayLayer
      id="roads-overlay"
      tiles={ROADS_TILES}
      maxzoom={19}
      attribution={ROADS_ATTRIBUTION}
      opacity={opacity}
    />
  );
}

/** Public-transport lines and stops (ÖPNVKarte) overlaid semi-transparently
 * on top of whichever base map is currently active. */
export function TransitOverlayLayer({ opacity }: { opacity: number }) {
  return (
    <TileOverlayLayer
      id="transit-overlay"
      tiles={TRANSIT_TILES}
      maxzoom={18}
      attribution={TRANSIT_ATTRIBUTION}
      opacity={opacity}
    />
  );
}

/** Strava global cycling heatmap (personal use, viewer's own Strava login) overlaid
 * on top of whichever base map is currently active. Strava serves z ≤ 15;
 * MapLibre overzooms beyond that. */
export function StravaHeatmapOverlayLayer({ opacity }: { opacity: number }) {
  // Remount on new cookies so tiles that failed without them are fetched again.
  const cookie = useStravaCookie();
  return (
    <TileOverlayLayer
      key={cookie ?? ""}
      id="strava-overlay"
      tiles={STRAVA_TILES}
      maxzoom={15}
      attribution={STRAVA_ATTRIBUTION}
      opacity={opacity}
    />
  );
}

/** POI markers as a circle layer with a hover tooltip (name, category and
 * whitelisted OSM detail tags). Clicking a marker pins the popup open (it no
 * longer closes on mouseleave) so desktop users can reach the Google Maps
 * link inside it; it closes via its close button. On touch devices, which
 * have no hover, this is also simply how the popup opens. */
export function PoiLayer({
  pois,
  color,
  label,
}: {
  pois: MapPoi[];
  color: string;
  label: string;
}) {
  const { map, isLoaded } = useMap();
  const id = useId();
  const sourceId = `poi-source-${id}`;
  const layerId = `poi-layer-${id}`;
  const t = useT();
  // Read translations through a ref so the (once-registered) map handlers
  // always render with the current language.
  const uiRef = useRef({
    label,
    details: t.routePlanner.layers.poiDetails,
    googleMapsLabel: t.routePlanner.layers.openInGoogleMaps,
  });
  uiRef.current = {
    label,
    details: t.routePlanner.layers.poiDetails,
    googleMapsLabel: t.routePlanner.layers.openInGoogleMaps,
  };

  useEffect(() => {
    if (!map || !isLoaded) return;

    map.addSource(sourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    map.addLayer({
      id: layerId,
      type: "circle",
      source: sourceId,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 7, 3, 12, 6],
        "circle-color": color,
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1.5,
        "circle-opacity": 0.9,
      },
    });

    // closeButton: touch has no hover to dismiss the popup with, so tapping
    // a POI needs an explicit way to close it again.
    const popup = new maplibregl.Popup({
      closeButton: true,
      closeOnClick: false,
      offset: 10,
      maxWidth: "260px",
    });

    const buildContent = (
      feature: maplibregl.MapGeoJSONFeature,
      coords: [number, number]
    ) => {
      const { label: catLabel, details, googleMapsLabel } = uiRef.current;
      const props = feature.properties as {
        name?: string | null;
        subtype?: string | null;
        tags?: string | Record<string, string>;
      };
      // MapLibre serializes nested feature properties to JSON strings.
      let tags: Record<string, string> = {};
      if (typeof props.tags === "string") {
        try {
          tags = JSON.parse(props.tags);
        } catch {
          tags = {};
        }
      } else if (props.tags) {
        tags = props.tags;
      }

      // Build popup DOM manually — OSM names/tags are untrusted input.
      // The map strips maplibre's own popup background (globals.css), so
      // this needs its own opaque card background or the text is unreadable
      // against the map underneath it.
      const div = document.createElement("div");
      div.className = "rounded-md border bg-popover p-3 text-popover-foreground shadow-md";
      div.style.fontSize = "12px";
      div.style.lineHeight = "1.45";
      const title = document.createElement("p");
      title.style.fontWeight = "600";
      title.textContent = props.name || catLabel;
      div.appendChild(title);
      const subtype = tags.shelter_type ?? props.subtype ?? null;
      if (props.name || subtype) {
        const sub = document.createElement("p");
        sub.style.opacity = "0.7";
        sub.textContent = props.name
          ? subtype
            ? `${catLabel} · ${subtype}`
            : catLabel
          : String(subtype);
        div.appendChild(sub);
      }
      const detailKeys = Object.keys(tags).filter(
        (k) => k !== "shelter_type" && tags[k]
      );
      if (detailKeys.length > 0) {
        const list = document.createElement("div");
        list.style.marginTop = "6px";
        list.style.display = "grid";
        list.style.gap = "2px";
        for (const key of detailKeys) {
          const row = document.createElement("p");
          const keyLabel = details.labels[key as keyof typeof details.labels] ?? key;
          let value = tags[key];
          if (value === "yes") value = details.yes;
          else if (value === "no") value = details.no;
          const strong = document.createElement("span");
          strong.style.opacity = "0.7";
          strong.textContent = `${keyLabel}: `;
          row.appendChild(strong);
          row.appendChild(document.createTextNode(value));
          list.appendChild(row);
        }
        div.appendChild(list);
      }
      const [lon, lat] = coords;
      const link = document.createElement("a");
      link.href = `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = googleMapsLabel;
      link.style.display = "block";
      link.style.marginTop = "8px";
      link.style.color = "var(--primary)";
      link.style.textDecoration = "underline";
      // popup lives outside the click-to-place-point map handlers, but stop
      // propagation anyway so a tap on the link can't also register as a
      // map click on touch devices.
      link.addEventListener("click", (ev) => ev.stopPropagation());
      div.appendChild(link);
      return div;
    };

    // set while a marker is pinned open via click — hover no longer moves
    // the popup around and mouseleave no longer closes it, so a desktop
    // user can actually reach the link inside (moving the cursor off the
    // small marker circle toward the popup would otherwise fire mouseleave
    // and close it before the click lands).
    let pinned = false;

    const showPopup = (
      e: maplibregl.MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }
    ) => {
      const feature = e.features?.[0];
      if (!feature) return;
      const coords: [number, number] =
        feature.geometry.type === "Point"
          ? (feature.geometry.coordinates as [number, number])
          : [e.lngLat.lng, e.lngLat.lat];
      // Popup#addTo() closes-then-reopens (firing a "close" event) whenever
      // the popup is already open, so calling it unconditionally on every
      // hover/click made the "close" listener below immediately un-pin a
      // marker right after handleClick had just pinned it. Only call addTo
      // for the actual first open.
      popup.setLngLat(coords).setDOMContent(buildContent(feature, coords));
      if (!popup.isOpen()) popup.addTo(map);
    };

    const handleClick = (
      e: maplibregl.MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }
    ) => {
      pinned = true;
      showPopup(e);
    };
    const handleEnter = (
      e: maplibregl.MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }
    ) => {
      map.getCanvas().style.cursor = "pointer";
      if (!pinned) showPopup(e);
    };
    const handleHoverMove = (
      e: maplibregl.MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }
    ) => {
      if (!pinned) showPopup(e);
    };
    const handleLeave = () => {
      map.getCanvas().style.cursor = "";
      if (!pinned) popup.remove();
    };
    // Closing is via the popup's own close button only (not a click
    // elsewhere on the map) — RoutePlannerPage's ClickCapture treats every
    // map click that doesn't land on a POI marker as "place a route point
    // here", so an outside-click-to-dismiss handler here would also drop an
    // unwanted waypoint every time a user dismissed a pinned popup.
    popup.on("close", () => {
      pinned = false;
    });

    map.on("click", layerId, handleClick); // touch devices have no hover
    map.on("mouseenter", layerId, handleEnter);
    map.on("mousemove", layerId, handleHoverMove);
    map.on("mouseleave", layerId, handleLeave);

    return () => {
      map.off("click", layerId, handleClick);
      map.off("mouseenter", layerId, handleEnter);
      map.off("mousemove", layerId, handleHoverMove);
      map.off("mouseleave", layerId, handleLeave);
      popup.remove();
      try {
        if (map.getLayer(layerId)) map.removeLayer(layerId);
        if (map.getSource(sourceId)) map.removeSource(sourceId);
      } catch {
        // map may already be destroyed
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, isLoaded]);

  useEffect(() => {
    if (!map || !isLoaded) return;
    const source = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    source.setData({
      type: "FeatureCollection",
      features: pois.map((p) => ({
        type: "Feature",
        properties: { name: p.name, subtype: p.subtype, tags: p.tags ?? {} },
        geometry: { type: "Point", coordinates: [p.lon, p.lat] },
      })),
    });
  }, [map, isLoaded, pois, sourceId]);

  useEffect(() => {
    if (!map || !isLoaded || !map.getLayer(layerId)) return;
    map.setPaintProperty(layerId, "circle-color", color);
  }, [map, isLoaded, layerId, color]);

  return null;
}

/** Semi-transparent forest polygons (from the wind-shelter corridor query). */
export function ForestLayer({ data }: { data: ForestGeoJson }) {
  const { map, isLoaded } = useMap();
  const id = useId();
  const sourceId = `forest-source-${id}`;
  const layerId = `forest-layer-${id}`;

  useEffect(() => {
    if (!map || !isLoaded) return;

    map.addSource(sourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    // Insert below any route line so the track stays fully visible.
    const routeLayerId = map.getStyle().layers?.find((l) => l.id.startsWith("route-layer-"))?.id;
    map.addLayer(
      {
        id: layerId,
        type: "fill",
        source: sourceId,
        paint: {
          "fill-color": "#16a34a",
          "fill-opacity": 0.2,
          "fill-outline-color": "#15803d",
        },
      },
      routeLayerId
    );

    return () => {
      try {
        if (map.getLayer(layerId)) map.removeLayer(layerId);
        if (map.getSource(sourceId)) map.removeSource(sourceId);
      } catch {
        // map may already be destroyed
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, isLoaded]);

  useEffect(() => {
    if (!map || !isLoaded) return;
    const source = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
    if (source) source.setData(data as unknown as FeatureCollection);
  }, [map, isLoaded, data, sourceId]);

  return null;
}

/** Route colored by wind exposure, drawn on top of the plain route line. */
export function WindExposureLayer({
  samples,
  weatherPoints,
}: {
  samples: WindShelterSample[];
  weatherPoints: GpxWeatherPoint[];
}) {
  const { map, isLoaded } = useMap();
  const id = useId();
  const sourceId = `wind-source-${id}`;
  const layerId = `wind-layer-${id}`;

  useEffect(() => {
    if (!map || !isLoaded) return;

    map.addSource(sourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    map.addLayer({
      id: layerId,
      type: "line",
      source: sourceId,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 5,
        "line-opacity": 0.9,
      },
    });

    return () => {
      try {
        if (map.getLayer(layerId)) map.removeLayer(layerId);
        if (map.getSource(sourceId)) map.removeSource(sourceId);
      } catch {
        // map may already be destroyed
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, isLoaded]);

  useEffect(() => {
    if (!map || !isLoaded) return;
    const source = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
    if (source) source.setData(buildWindSegments(samples, weatherPoints));
  }, [map, isLoaded, samples, weatherPoints, sourceId]);

  return null;
}
