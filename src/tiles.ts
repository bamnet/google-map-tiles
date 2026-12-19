import { AuthManager, isAuthManager, type TilesAuth } from "./auth.ts";
import { tilesApiError } from "./errors.ts";

export const API_BASE_URL = "https://tile.googleapis.com";

/** A geographic area, bounded by latitudes and longitudes in degrees. */
export interface LatLngBounds {
  /** Northern latitude. */
  north: number;
  /** Southern latitude. */
  south: number;
  /** Eastern longitude. */
  east: number;
  /** Western longitude. */
  west: number;
}

/**
 * Defines a rectangular region and the maximum zoom level at which
 * data is available in that region.
 */
export interface ZoomRectangle extends LatLngBounds {
  maxZoom: number;
}

/**
 * Contains copyright information and maximum zoom level data for a given viewport.
 */
export interface ViewportResponse {
  copyright: string;
  maxZoomRects: Array<ZoomRectangle>;
}

/**
 * Represents the available map types for requesting tiles.
 */
export enum MapType {
  /** Standard Google Maps roadmap tiles. */
  Roadmap = "roadmap",
  /** Satellite imagery tiles. */
  Satellite = "satellite",
  /**
   * Terrain tiles with relief information. Requires the
   * {@link LayerType.Roadmap} layer type.
   */
  Terrain = "terrain",
}

/**
 * Represents the available layer types for requesting tiles.
 */
export enum LayerType {
  /**
   * Road names and outlines. Required with {@link MapType.Terrain}, optional
   * with {@link MapType.Satellite}, and no effect on {@link MapType.Roadmap}.
   */
  Roadmap = "layerRoadmap",
  /** Outline areas where Street View is available. */
  StreetView = "layerStreetview",
  /** Display current traffic. */
  Traffic = "layerTraffic",
}

/**
 * Represents the available label scales for tiles.
 */
export enum Scale {
  /** Standard label size. The default. */
  Factor1x = "scaleFactor1x",
  /** Doubles label size and removes minor feature labels. */
  Factor2x = "scaleFactor2x",
  /** Quadruples label size and removes minor feature labels. */
  Factor4x = "scaleFactor4x",
}

/**
 * Represents the available tile image formats.
 */
export enum ImageFormat {
  /** PNG, which supports transparency. */
  PNG = "png",
  /** JPEG. Not recommended for overlays, since it has no transparency. */
  JPEG = "jpeg",
}

/**
 * Configuration options used when creating a new Tile API session.
 * @see https://developers.google.com/maps/documentation/tile/session_tokens
 */
export interface SessionOptions {
  /** The type of map tiles to request (e.g., roadmap, satellite). */
  mapType: MapType | `${MapType}`;
  /** An IETF language tag for labels on the map tiles (e.g., "en-US"). */
  language: string;
  /** A CLDR region identifier for the user's location (e.g., "US"). */
  region: string;
  /**
   * The image format for the tiles. Chosen automatically if omitted.
   */
  imageFormat?: ImageFormat | `${ImageFormat}`;
  /**
   * The label scale for the tiles.
   * @default "scaleFactor1x"
   */
  scale?: Scale | `${Scale}`;
  /**
   * Whether to return high-resolution tiles. Only has an effect with a
   * {@link Scale.Factor2x} or {@link Scale.Factor4x} scale.
   */
  highDpi?: boolean;
  /**
   * Layers to add to the map. {@link MapType.Terrain} requires
   * {@link LayerType.Roadmap}.
   */
  layerTypes?: Array<LayerType | `${LayerType}`>;
  /** Style objects for map features. Only valid with {@link MapType.Roadmap}. */
  styles?: Array<unknown>;
  /**
   * Whether to render `layerTypes` as a separate overlay, without the base
   * map. Ignored if no `layerTypes` are given.
   */
  overlay?: boolean;
  /**
   * An array of values specifying additional options to apply.
   */
  apiOptions?: Array<string>;
}

/**
 * Contains the details of an active map session, returned by `createSession`.
 * This information is needed for subsequent tile and viewport requests.
 */
export interface SessionResponse {
  session: string;
  /** Expiration time, in seconds since the epoch (e.g. "1792807483"). */
  expiry: string;
  tileWidth: number;
  tileHeight: number;
  imageFormat: string;
}

/** Options for constructing a {@link GoogleMapTiles} client. */
export interface ClientOptions {
  /**
   * Base URL for API and tile requests.
   * @default "https://tile.googleapis.com"
   */
  baseUrl?: string;
  /**
   * How long before a cached bearer token expires to refresh it. Capped at
   * half of each token's remaining lifetime.
   * @default 60000
   */
  tokenRefreshMarginMs?: number;
}

/** Options for {@link GoogleMapTiles.fetchTile}. */
export interface FetchTileOptions {
  /**
   * Tile orientation in degrees. Omitted unless given: the API rejects
   * satellite tiles with any orientation parameter.
   */
  orientation?: number;
  /** Cancels the tile request if aborted. */
  signal?: AbortSignal;
}

/** How long before expiry {@link GoogleMapTiles.isExpiring} reports true. */
const DEFAULT_EXPIRY_MARGIN_MS = 60 * 60 * 1000;

/**
 * Client for the Google Maps Tiles API v1.
 * Manages sessions and provides methods to fetch map tiles and viewport information.
 *
 * Has no dependency on MapLibre and runs anywhere `fetch` is available.
 */
export class GoogleMapTiles {
  readonly apiKey: string | undefined;
  session: SessionResponse | null = null;

  private readonly auth: AuthManager;
  private lastOptions: SessionOptions | null = null;
  private readonly baseUrl: string;

  /**
   * Creates a new GoogleMapTiles client.
   * @param auth Google Maps API key, bearer token, or token provider
   * @param options Optional client configuration
   */
  constructor(auth: TilesAuth, options: ClientOptions = {}) {
    this.auth = isAuthManager(auth)
      ? auth
      : new AuthManager(auth, options.tokenRefreshMarginMs);
    this.apiKey = this.auth.apiKey;
    this.baseUrl = options.baseUrl ?? API_BASE_URL;
  }

  /**
   * Creates a new map session with the specified parameters.
   * @param request The session configuration
   * @returns Session details including token and expiry
   * @throws {TilesApiError} If the API rejects the request
   */
  async createSession(request: SessionOptions): Promise<SessionResponse> {
    const url =
      this.auth.mode === "apiKey"
        ? `${this.baseUrl}/v1/createSession?key=${this.apiKey}`
        : `${this.baseUrl}/v1/createSession`;
    const response = await this.auth.fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      throw await tilesApiError(response, "Error creating session");
    }

    this.session = (await response.json()) as SessionResponse;
    this.lastOptions = request;
    return this.session;
  }

  /**
   * Creates a new session using the options from the last
   * {@link createSession} call.
   * @throws {Error} If no session has been created yet
   * @throws {TilesApiError} If the API rejects the request
   */
  async refreshSession(): Promise<SessionResponse> {
    if (!this.lastOptions) {
      throw new Error("Session not created. Call createSession() first.");
    }
    return await this.createSession(this.lastOptions);
  }

  /** The options the current session was created with, if any. */
  get sessionOptions(): Readonly<SessionOptions> | null {
    return this.lastOptions;
  }

  /**
   * The time the current session expires, or null if there is no session.
   */
  expiresAt(): Date | null {
    if (!this.session) {
      return null;
    }
    return new Date(Number(this.session.expiry) * 1000);
  }

  /**
   * Whether the session is missing, expired, or expires within `marginMs`.
   * @param marginMs How far ahead of expiry to report true (default: 1 hour)
   */
  isExpiring(marginMs: number = DEFAULT_EXPIRY_MARGIN_MS): boolean {
    const expiresAt = this.expiresAt();
    return !expiresAt || expiresAt.getTime() - Date.now() <= marginMs;
  }

  /**
   * Gets the attribution and available zoom levels for an area, e.g. the
   * visible map. Show the returned `copyright` wherever tiles are shown.
   * @param zoom Zoom level
   * @param bounds The area, e.g. from {@link tileBounds} for tiles you show
   * @returns Viewport details including copyright and zoom rectangles
   * @throws {Error} If no session exists
   * @throws {TilesApiError} If the API rejects the request
   */
  async getViewport(
    zoom: number,
    bounds: LatLngBounds,
  ): Promise<ViewportResponse> {
    if (!this.session) {
      throw new Error("Session not created. Call createSession() first.");
    }

    const keyParam = this.auth.mode === "apiKey" ? `&key=${this.apiKey}` : "";
    const url = `${this.baseUrl}/tile/v1/viewport?session=${this.session.session}${keyParam}&zoom=${zoom}&north=${bounds.north}&south=${bounds.south}&east=${bounds.east}&west=${bounds.west}`;
    const response = await this.auth.fetch(url);

    if (!response.ok) {
      throw await tilesApiError(response, "Error fetching viewport");
    }

    return (await response.json()) as ViewportResponse;
  }

  /**
   * Generates a tile URL template with `{z}`, `{x}` and `{y}` placeholders,
   * suitable for the `tiles` array of a MapLibre raster source.
   *
   * With bearer token authentication, the URL carries no credentials and must
   * be paired with {@link fetchTile} or {@link authHeaders}.
   * @throws {Error} If no session exists
   */
  tileUrlTemplate(): string {
    if (!this.session) {
      throw new Error("Session not created. Call createSession() first.");
    }

    const keyParam = this.auth.mode === "apiKey" ? `&key=${this.apiKey}` : "";
    return `${this.baseUrl}/v1/2dtiles/{z}/{x}/{y}?session=${this.session.session}${keyParam}`;
  }

  /**
   * Generates a URL for fetching a specific map tile.
   *
   * With bearer token authentication, the URL carries no credentials and must
   * be paired with {@link fetchTile} or {@link authHeaders}.
   * @param z Zoom level
   * @param x Tile X coordinate
   * @param y Tile Y coordinate
   * @param orientation Tile orientation in degrees. Omitted unless given:
   *   the API rejects satellite tiles with any orientation parameter.
   * @returns URL to fetch the tile image
   * @throws {Error} If no session exists
   */
  tileUrl(z: number, x: number, y: number, orientation?: number): string {
    if (!this.session) {
      throw new Error("Session not created. Call createSession() first.");
    }

    const keyParam = this.auth.mode === "apiKey" ? `&key=${this.apiKey}` : "";
    const url = `${this.baseUrl}/v1/2dtiles/${z}/${x}/${y}?session=${this.session.session}${keyParam}`;
    return orientation === undefined
      ? url
      : `${url}&orientation=${orientation}`;
  }

  /**
   * Fetches a specific map tile, attaching bearer auth headers when using
   * OAuth/JWT authentication and retrying once on a non-session 401 when a
   * cached token provider is configured.
   * @throws {Error} If no session exists
   * @throws {TilesApiError} If the API rejects the request
   */
  async fetchTile(
    z: number,
    x: number,
    y: number,
    options: FetchTileOptions = {},
  ): Promise<Response> {
    const url = this.tileUrl(z, x, y, options.orientation);
    const response = await this.auth.fetch(url, { signal: options.signal });
    if (!response.ok) {
      throw await tilesApiError(response, `Error fetching tile ${z}/${x}/${y}`);
    }
    return response;
  }

  /**
   * Returns the authentication headers for this client (empty in API key mode).
   * Useful when wiring bearer auth into MapLibre's `transformRequest` or a
   * custom HTTP client.
   */
  async authHeaders(): Promise<Record<string, string>> {
    return await this.auth.headers();
  }
}

/**
 * Internal helper used by {@link SessionPool} so pooled clients share a single
 * {@link AuthManager} (token cache and in-flight deduplication).
 */
export function createClientWithAuth(
  auth: AuthManager,
  options: ClientOptions = {},
): GoogleMapTiles {
  return new GoogleMapTiles(auth as unknown as TilesAuth, options);
}
