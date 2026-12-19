import type { TilesAuth } from "./auth.ts";
import {
  type ClientOptions,
  GoogleMapTiles,
  type SessionOptions,
  type SessionResponse,
} from "./tiles.ts";

/**
 * Tile size, in CSS pixels, for Google 2D tiles. Tiles use the standard
 * 256px Web Mercator grid; high-DPI sessions return 512px images for the
 * same tiles, which MapLibre renders at this size.
 */
export const TILE_SIZE = 256;

/**
 * A MapLibre raster source. Structurally compatible with MapLibre's
 * `RasterSourceSpecification`, without depending on maplibre-gl.
 */
export interface RasterSource {
  type: "raster";
  tiles: string[];
  tileSize: number;
  attribution?: string;
}

/** A raster layer. Structurally compatible with MapLibre's `RasterLayerSpecification`. */
export interface RasterLayer {
  id: string;
  type: "raster";
  source: string;
}

/**
 * A MapLibre style containing Google tiles. Structurally compatible with
 * MapLibre's `StyleSpecification`.
 */
export interface Style {
  version: 8;
  sources: Record<string, RasterSource>;
  layers: RasterLayer[];
}

/** Options for {@link createGoogleSource}. */
export interface SourceOptions extends ClientOptions {
  /**
   * Attribution text for the source. Google's policies require showing the
   * `copyright` from {@link GoogleMapTiles.getViewport} for the visible area,
   * which changes as the map moves; see the README.
   */
  attribution?: string;
}

/** Options for {@link createGoogleStyle}. */
export interface StyleOptions extends SourceOptions {
  /** @default "google-map-tiles" */
  sourceId?: string;
  /** @default "google-map-tiles" */
  layerId?: string;
}

/** A Google tile source together with the session that backs it. */
export interface GoogleSource {
  /** A plain MapLibre raster source: pass to `map.addSource()` or embed in a style. */
  source: RasterSource;
  session: SessionResponse;
  /** When the session, and therefore the tile URLs, stop working. */
  expiresAt: Date;
}

/**
 * Creates a Tile API session and returns a MapLibre raster source for it.
 *
 * The result is plain JSON, so it can be built on a server and sent to any
 * MapLibre client. Tile URLs stop working at `expiresAt`; create a new source
 * before then.
 *
 * With API key auth (the primary mode for standalone styles), tile URLs
 * include the API key. With bearer token auth, tile URLs omit `?key=` and
 * carry no HTTP headers (MapLibre style JSON has no `headers` field), so use
 * bearer auth here only with an authenticating tile proxy (`baseUrl`) or
 * client-side header injection (e.g. `transformRequest`).
 * @throws {TilesApiError} If the API rejects the session
 */
export async function createGoogleSource(
  auth: TilesAuth,
  options: SessionOptions,
  sourceOptions: SourceOptions = {},
): Promise<GoogleSource> {
  const client = new GoogleMapTiles(auth, sourceOptions);
  const session = await client.createSession(options);
  return {
    source: {
      type: "raster",
      tiles: [client.tileUrlTemplate()],
      tileSize: TILE_SIZE,
      attribution: sourceOptions.attribution,
    },
    session,
    expiresAt: client.expiresAt() as Date,
  };
}

/**
 * Creates a complete MapLibre style containing a single Google tile layer.
 *
 * Useful for serving a style URL to clients that load styles by URL, such as
 * MapLibre Native or Flutter apps. Like {@link createGoogleSource}, the style
 * stops working at `expiresAt`.
 *
 * With bearer token auth, tile URLs omit `?key=` and carry no HTTP headers,
 * so pair it with an authenticating tile proxy (`baseUrl`) or client-side
 * header injection (e.g. `transformRequest`).
 * @throws {TilesApiError} If the API rejects the session
 */
export async function createGoogleStyle(
  auth: TilesAuth,
  options: SessionOptions,
  styleOptions: StyleOptions = {},
): Promise<{ style: Style; expiresAt: Date }> {
  const sourceId = styleOptions.sourceId ?? "google-map-tiles";
  const layerId = styleOptions.layerId ?? "google-map-tiles";
  const { source, expiresAt } = await createGoogleSource(
    auth,
    options,
    styleOptions,
  );
  return {
    style: {
      version: 8,
      sources: { [sourceId]: source },
      layers: [{ id: layerId, type: "raster", source: sourceId }],
    },
    expiresAt,
  };
}
