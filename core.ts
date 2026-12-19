/**
 * The MapLibre-independent core: the Tile API client, a session pool,
 * helpers that build plain MapLibre source and style JSON, and the Google Maps
 * logo. Runs anywhere `fetch` is available,
 * including servers, and does not require maplibre-gl.
 *
 * @module
 */
export type { BearerToken, TilesAuth, TokenProvider } from "./src/auth.ts";

export {
  API_BASE_URL,
  GoogleMapTiles,
  ImageFormat,
  LayerType,
  MapType,
  Scale,
} from "./src/tiles.ts";
export type {
  ClientOptions,
  FetchTileOptions,
  LatLngBounds,
  SessionOptions,
  SessionResponse,
  ViewportResponse,
  ZoomRectangle,
} from "./src/tiles.ts";

export { MAX_LATITUDE, tileAt, tileBounds } from "./src/tile_math.ts";
export type { LatLng, TileCoord } from "./src/tile_math.ts";

export { TilesApiError } from "./src/errors.ts";
export type { GoogleApiErrorBody } from "./src/errors.ts";

export { SessionPool, sessionKey } from "./src/session_pool.ts";
export type { SessionPoolOptions } from "./src/session_pool.ts";

export { GOOGLE_MAPS_LOGO } from "./src/google_logo.ts";
export type {
  GoogleMapsLogo,
  LogoImage,
  LogoVariant,
} from "./src/google_logo.ts";

export {
  createGoogleSource,
  createGoogleStyle,
  TILE_SIZE,
} from "./src/maplibre_style.ts";
export type {
  GoogleSource,
  RasterLayer,
  RasterSource,
  SourceOptions,
  Style,
  StyleOptions,
} from "./src/maplibre_style.ts";
