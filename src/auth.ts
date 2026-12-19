/**
 * A bearer token returned by a {@link TokenProvider}.
 *
 * Pass a bare string for a JWT (whose `exp` claim is read automatically) or an
 * opaque OAuth 2.0 access token (which is not cached across requests; only
 * concurrent in-flight calls are deduplicated). Pass `{ token, expiresAt }` to
 * supply an explicit expiry for caching opaque tokens.
 */
export type BearerToken =
  | string
  | {
      /** OAuth 2.0 access token or signed JWT (without the "Bearer " prefix). */
      token: string;
      /**
       * When the token expires, as a `Date` or milliseconds since the epoch.
       * Optional for JWTs, whose `exp` claim is decoded automatically.
       */
      expiresAt?: Date | number;
    };

/**
 * Callback that returns an OAuth 2.0 access token or signed JWT for
 * authenticating Map Tiles API requests.
 */
export type TokenProvider = () => BearerToken | Promise<BearerToken>;

/**
 * Credentials for authenticating Map Tiles API requests.
 *
 * Pass a Google Maps API key string (or `{ apiKey }`), a static bearer token
 * (`{ token, projectId? }`), or an async token provider
 * (`{ getToken, projectId? }`).
 */
export type TilesAuth =
  | string
  | { apiKey: string }
  | {
      /** Static OAuth 2.0 access token or signed JWT (without "Bearer "). */
      token: string;
      /** Optional GCP project ID sent as `X-Goog-User-Project`. */
      projectId?: string;
    }
  | {
      /** Called on demand to obtain or refresh a bearer token. */
      getToken: TokenProvider;
      /** Optional GCP project ID sent as `X-Goog-User-Project`. */
      projectId?: string;
    };

/** How long before a cached bearer token expires to refresh it. */
export const DEFAULT_TOKEN_REFRESH_MARGIN_MS = 60_000;

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Decodes the numeric `exp` claim of a JWT into milliseconds since the epoch,
 * without verifying the signature. Returns `undefined` for non-JWTs or
 * malformed tokens.
 */
export function decodeJwtExpiry(token: string): number | undefined {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1] || !BASE64URL_RE.test(parts[1])) {
    return undefined;
  }
  const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  try {
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (
      payload &&
      typeof payload === "object" &&
      "exp" in payload &&
      typeof payload.exp === "number" &&
      Number.isFinite(payload.exp)
    ) {
      return payload.exp * 1000;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Returns true if a 401 response looks like an invalid Map Tiles `session`
 * token rather than an expired bearer token.
 */
async function isSessionAuthError(response: Response): Promise<boolean> {
  try {
    const body = (await response.clone().json())?.error;
    return (
      typeof body?.message === "string" && body.message.includes('"session"')
    );
  } catch {
    return false;
  }
}

interface ResolvedToken {
  token: string;
  cacheable: boolean;
}

/**
 * Normalizes {@link TilesAuth} and manages bearer token caching, single-flight
 * deduplication, proactive refresh, and single non-session 401 retry.
 */
export class AuthManager {
  readonly mode: "apiKey" | "bearer";
  readonly apiKey: string | undefined;
  readonly canRefresh: boolean;

  private readonly staticToken: string | undefined;
  private readonly getTokenFn: TokenProvider | undefined;
  private readonly projectId: string | undefined;
  private readonly refreshMarginMs: number;
  private cached: { token: string; refreshAt: number } | null = null;
  private inflight: Promise<ResolvedToken> | null = null;

  constructor(
    auth: TilesAuth,
    refreshMarginMs: number = DEFAULT_TOKEN_REFRESH_MARGIN_MS,
  ) {
    this.refreshMarginMs = refreshMarginMs;
    if (typeof auth === "string") {
      this.mode = "apiKey";
      this.apiKey = auth;
      this.canRefresh = false;
    } else if ("apiKey" in auth) {
      this.mode = "apiKey";
      this.apiKey = auth.apiKey;
      this.canRefresh = false;
    } else if ("token" in auth) {
      this.mode = "bearer";
      this.staticToken = auth.token.trim();
      this.projectId = auth.projectId?.trim() || undefined;
      this.canRefresh = false;
    } else {
      this.mode = "bearer";
      this.getTokenFn = auth.getToken;
      this.projectId = auth.projectId?.trim() || undefined;
      this.canRefresh = true;
    }
  }

  /** Returns the authentication headers to attach to a request. */
  async headers(): Promise<Record<string, string>> {
    if (this.mode === "apiKey") {
      return {};
    }
    const { token } = await this.resolveToken();
    return this.projectId
      ? {
          Authorization: `Bearer ${token}`,
          "X-Goog-User-Project": this.projectId,
        }
      : { Authorization: `Bearer ${token}` };
  }

  /**
   * Executes `fetch` with authentication headers applied in bearer mode.
   * For refreshable cached tokens, retries once on a non-session 401 after
   * invalidating the stale token.
   */
  async fetch(url: string, init?: RequestInit): Promise<Response> {
    if (this.mode === "apiKey") {
      return await fetch(url, init);
    }

    // Do not bind init?.signal to getToken(): cancelling one tile must not
    // abort a shared token refresh for other in-flight requests.
    const { token, cached } = await this.resolveToken();
    let response = await fetch(url, {
      ...init,
      headers: this.buildHeaders(token, init?.headers),
    });

    if (
      response.status === 401 &&
      cached &&
      this.canRefresh &&
      !init?.signal?.aborted
    ) {
      if (!(await isSessionAuthError(response))) {
        this.invalidateToken(token);
        const next = await this.resolveToken();
        if (next.token !== token) {
          response = await fetch(url, {
            ...init,
            headers: this.buildHeaders(next.token, init?.headers),
          });
        }
      }
    }

    return response;
  }

  private async resolveToken(): Promise<{ token: string; cached: boolean }> {
    if (this.staticToken !== undefined) {
      return { token: this.staticToken, cached: false };
    }
    if (this.cached && Date.now() < this.cached.refreshAt) {
      return { token: this.cached.token, cached: true };
    }
    if (this.inflight) {
      const result = await this.inflight;
      return { token: result.token, cached: result.cacheable };
    }

    const getTokenFn = this.getTokenFn as TokenProvider;
    let settled = false;
    let pending: Promise<ResolvedToken> | null = null;
    const run = (async (): Promise<ResolvedToken> => {
      try {
        const raw = await getTokenFn();
        const token = (typeof raw === "string" ? raw : raw.token).trim();
        if (!token) {
          throw new Error("Token provider returned an empty token.");
        }
        const expiresAt = typeof raw === "string" ? undefined : raw.expiresAt;
        const expiresAtMs =
          expiresAt !== undefined
            ? expiresAt instanceof Date
              ? expiresAt.getTime()
              : expiresAt
            : decodeJwtExpiry(token);

        if (expiresAtMs !== undefined && Number.isFinite(expiresAtMs)) {
          const lifetime = expiresAtMs - Date.now();
          if (lifetime > 0) {
            const margin = Math.min(this.refreshMarginMs, lifetime / 2);
            if (this.inflight === pending) {
              this.cached = { token, refreshAt: expiresAtMs - margin };
            }
          } else if (this.inflight === pending) {
            this.cached = null;
          }
          return { token, cacheable: true };
        }

        if (this.inflight === pending) {
          this.cached = null;
        }
        return { token, cacheable: false };
      } finally {
        settled = true;
        if (this.inflight === pending) {
          this.inflight = null;
        }
      }
    })();

    if (!settled) {
      pending = run;
      this.inflight = run;
    }

    const result = await run;
    return { token: result.token, cached: result.cacheable };
  }

  private invalidateToken(failedToken: string): void {
    if (this.cached && this.cached.token === failedToken) {
      this.cached = null;
    }
  }

  private buildHeaders(token: string, base?: HeadersInit): Headers {
    const headers = new Headers(base);
    headers.set("Authorization", `Bearer ${token}`);
    if (this.projectId) {
      headers.set("X-Goog-User-Project", this.projectId);
    }
    return headers;
  }
}

/** Returns true if `value` is an internal {@link AuthManager} instance. */
export function isAuthManager(value: unknown): value is AuthManager {
  return value instanceof AuthManager;
}
