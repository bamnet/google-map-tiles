import { afterEach, expect, mock, spyOn, test } from "bun:test";
import {
  GoogleMapTiles,
  ImageFormat,
  MapType,
  Scale,
  type SessionOptions,
} from "./tiles.ts";
import { mockTilesApi } from "./test_helpers.ts";

// Mock responses
const mockSessionResponse = {
  session: "mock-session-token",
  // Seconds since the epoch, as returned by the API. Two weeks from now.
  expiry: String(Math.floor(Date.now() / 1000) + 14 * 24 * 60 * 60),
  tileWidth: 256,
  tileHeight: 256,
  imageFormat: "png",
};

const mockViewportResponse = {
  copyright: "Mock Copyright © 2025",
  maxZoomRects: [
    {
      maxZoom: 21,
      north: 41.0,
      south: 39.0,
      east: -71.0,
      west: -79.0,
    },
  ],
};

afterEach(() => {
  mock.restore();
});

/**
 * Replaces fetch with one that returns a successful session response. The
 * cast is needed because Bun's fetch type also requires `preconnect`.
 */
function mockSession() {
  return spyOn(globalThis, "fetch").mockImplementation((() =>
    Promise.resolve(
      Response.json(mockSessionResponse),
    )) as unknown as typeof fetch);
}

// Setup and teardown utilities
function createTestContext() {
  const originalFetch = globalThis.fetch;
  return {
    cleanup: () => {
      globalThis.fetch = originalFetch;
    },
    mockFetch: (response: unknown, status = 200) => {
      globalThis.fetch = (() =>
        Promise.resolve(
          Response.json(response, { status }),
        )) as unknown as typeof fetch;
    },
  };
}

test("GoogleMapTiles - createSession", async () => {
  const ctx = createTestContext();
  ctx.mockFetch(mockSessionResponse);

  try {
    const apiKey = "test-api-key";
    const googleMapTiles = new GoogleMapTiles(apiKey);
    const sessionRequest: SessionOptions = {
      mapType: MapType.Satellite,
      language: "en-US",
      region: "us",
    };

    const session = await googleMapTiles.createSession(sessionRequest);
    expect(session).toEqual(mockSessionResponse);
  } finally {
    ctx.cleanup();
  }
});

test("GoogleMapTiles - createSession failure", async () => {
  const ctx = createTestContext();
  ctx.mockFetch(
    {
      error: {
        code: 403,
        message: "Requests from referer https://test/ are blocked.",
        errors: [
          {
            message: "Requests from referer https://test/ are blocked.",
            domain: "global",
            reason: "forbidden",
          },
        ],
      },
    },
    403,
  );

  try {
    const apiKey = "test-api-key";
    const googleMapTiles = new GoogleMapTiles(apiKey);
    const sessionRequest: SessionOptions = {
      mapType: MapType.Satellite,
      language: "en-US",
      region: "us",
    };

    await expect(googleMapTiles.createSession(sessionRequest)).rejects.toThrow(
      "Error creating session: 403 Requests from referer https://test/ are blocked.",
    );
  } finally {
    ctx.cleanup();
  }
});

test("GoogleMapTiles - getViewport", async () => {
  const ctx = createTestContext();
  ctx.mockFetch(mockSessionResponse);

  try {
    const apiKey = "test-api-key";
    const googleMapTiles = new GoogleMapTiles(apiKey);
    const sessionRequest: SessionOptions = {
      mapType: MapType.Satellite,
      language: "en-US",
      region: "us",
    };

    await googleMapTiles.createSession(sessionRequest);

    ctx.mockFetch(mockViewportResponse);
    const viewport = await googleMapTiles.getViewport(10, {
      north: 40,
      south: 30,
      east: -70,
      west: -80,
    });
    expect(viewport).toEqual(mockViewportResponse);
  } finally {
    ctx.cleanup();
  }
});

test("GoogleMapTiles - getViewport failure", async () => {
  const ctx = createTestContext();
  ctx.mockFetch(mockSessionResponse);

  try {
    const apiKey = "test-api-key";
    const googleMapTiles = new GoogleMapTiles(apiKey);
    const sessionRequest: SessionOptions = {
      mapType: MapType.Satellite,
      language: "en-US",
      region: "us",
    };

    await googleMapTiles.createSession(sessionRequest);

    ctx.mockFetch({}, 500);
    await expect(
      googleMapTiles.getViewport(10, {
        north: 40,
        south: 30,
        east: -70,
        west: -80,
      }),
    ).rejects.toThrow("Error fetching viewport");
  } finally {
    ctx.cleanup();
  }
});

test("GoogleMapTiles - tileUrlTemplate", async () => {
  const ctx = createTestContext();
  ctx.mockFetch(mockSessionResponse);

  try {
    const apiKey = "test-api-key";
    const googleMapTiles = new GoogleMapTiles(apiKey);
    const sessionRequest: SessionOptions = {
      mapType: MapType.Satellite,
      language: "en-US",
      region: "us",
    };

    await googleMapTiles.createSession(sessionRequest);

    const tileUrlTemplate = googleMapTiles.tileUrlTemplate();

    expect(tileUrlTemplate).toContain("key=test-api-key");
    expect(tileUrlTemplate).toContain("session=mock-session-token");
    expect(tileUrlTemplate).toContain("/v1/2dtiles/{z}/{x}/{y}");
  } finally {
    ctx.cleanup();
  }
});

test("GoogleMapTiles - tileUrl", async () => {
  const ctx = createTestContext();
  ctx.mockFetch(mockSessionResponse);

  try {
    const apiKey = "test-api-key";
    const googleMapTiles = new GoogleMapTiles(apiKey);
    const sessionRequest: SessionOptions = {
      mapType: MapType.Satellite,
      language: "en-US",
      region: "us",
    };

    await googleMapTiles.createSession(sessionRequest);

    const tileUrl = googleMapTiles.tileUrl(15, 6294, 13288);

    expect(tileUrl).toContain("key=test-api-key");
    expect(tileUrl).toContain("session=mock-session-token");
    expect(tileUrl).toContain("/15/6294/13288");
    expect(tileUrl).not.toContain("orientation");
    expect(googleMapTiles.tileUrl(15, 6294, 13288, 90)).toEndWith(
      "&orientation=90",
    );
  } finally {
    ctx.cleanup();
  }
});

test("GoogleMapTiles - expiresAt and isExpiring", async () => {
  mockSession();
  const client = new GoogleMapTiles("test-api-key");
  expect(client.expiresAt()).toBeNull();
  expect(client.isExpiring()).toBe(true);

  await client.createSession({
    mapType: MapType.Roadmap,
    language: "en-US",
    region: "us",
  });

  expect(client.expiresAt()?.getTime()).toBe(
    Number(mockSessionResponse.expiry) * 1000,
  );
  expect(client.isExpiring()).toBe(false);
  // Within a 15-day margin, a two-week session counts as expiring.
  expect(client.isExpiring(15 * 24 * 60 * 60 * 1000)).toBe(true);
});

test("GoogleMapTiles - refreshSession reuses the last options", async () => {
  const fetchSpy = mockSession();
  const client = new GoogleMapTiles("test-api-key");
  const options: SessionOptions = {
    mapType: MapType.Terrain,
    language: "fr",
    region: "fr",
  };

  await client.createSession(options);
  await client.refreshSession();

  const bodies = fetchSpy.mock.calls.map(([, init]) =>
    JSON.parse(init?.body as string),
  );
  expect(bodies).toEqual([options, options]);
});

test("GoogleMapTiles - refreshSession requires a session", async () => {
  const client = new GoogleMapTiles("test-api-key");
  await expect(client.refreshSession()).rejects.toThrow("Session not created");
});

test("GoogleMapTiles - uses the baseUrl option", async () => {
  const fetchSpy = mockSession();
  const client = new GoogleMapTiles("test-api-key", {
    baseUrl: "https://tiles.example.com",
  });

  await client.createSession({
    mapType: MapType.Roadmap,
    language: "en-US",
    region: "us",
  });

  expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual([
    "https://tiles.example.com/v1/createSession?key=test-api-key",
  ]);
  expect(client.tileUrlTemplate()).toStartWith(
    "https://tiles.example.com/v1/2dtiles/{z}/{x}/{y}?",
  );
});

test("SessionOptions - enums and their string values are interchangeable", () => {
  const withEnums: SessionOptions = {
    mapType: MapType.Satellite,
    language: "en-US",
    region: "US",
    scale: Scale.Factor2x,
    imageFormat: ImageFormat.JPEG,
  };
  const withStrings: SessionOptions = {
    mapType: "satellite",
    language: "en-US",
    region: "US",
    scale: "scaleFactor2x",
    imageFormat: "jpeg",
  };
  // Both send the same request body.
  expect(JSON.stringify(withEnums)).toBe(JSON.stringify(withStrings));

  // Invalid values are compile errors (checked by `bun run check`).
  const invalid: SessionOptions[] = [
    // @ts-expect-error: Street View needs the Street View Tiles API.
    { mapType: "streetview", language: "en-US", region: "US" },
    // @ts-expect-error: not a scale value.
    { ...withStrings, scale: "2x" },
    // @ts-expect-error: not an image format.
    { ...withStrings, imageFormat: "webp" },
  ];
  expect(invalid).toHaveLength(3);
});

test("GoogleMapTiles - getViewport sends each bound as its own parameter", async () => {
  const fetchSpy = mockTilesApi();
  const client = new GoogleMapTiles("test-api-key");
  await client.createSession({
    mapType: MapType.Roadmap,
    language: "en-US",
    region: "US",
  });

  await client.getViewport(10, { north: 40, south: 30, east: -70, west: -80 });
  const url = new URL(String(fetchSpy.mock.calls.at(-1)?.[0]));
  expect(url.pathname).toBe("/tile/v1/viewport");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    zoom: "10",
    north: "40",
    south: "30",
    east: "-70",
    west: "-80",
  });
  mock.restore();
});

test("GoogleMapTiles - accepts { apiKey } object auth", async () => {
  const fetchSpy = mockTilesApi();
  const client = new GoogleMapTiles({ apiKey: "obj-key" });
  expect(client.apiKey).toBe("obj-key");
  expect(await client.authHeaders()).toEqual({});

  await client.createSession({
    mapType: MapType.Roadmap,
    language: "en-US",
    region: "US",
  });

  const url = String(fetchSpy.mock.calls[0]?.[0]);
  expect(url).toBe("https://tile.googleapis.com/v1/createSession?key=obj-key");
  expect(client.tileUrl(1, 2, 3)).toContain("key=obj-key");
});

test("GoogleMapTiles - fetchTile in API key mode sends orientation and signal", async () => {
  const fetchSpy = mockTilesApi();
  const client = new GoogleMapTiles("test-api-key");
  await client.createSession({
    mapType: MapType.Roadmap,
    language: "en-US",
    region: "US",
  });

  const abort = new AbortController();
  const res = await client.fetchTile(4, 5, 6, {
    orientation: 90,
    signal: abort.signal,
  });
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(
    new Uint8Array([1, 2, 3]),
  );

  const [url, init] = fetchSpy.mock.calls.at(-1) as [string, RequestInit];
  expect(url).toBe(
    "https://tile.googleapis.com/v1/2dtiles/4/5/6?session=session-1&key=test-api-key&orientation=90",
  );
  expect(init.signal).toBe(abort.signal);

  mock.restore();
  mockTilesApi({ tileStatus: 404 });
  await expect(client.fetchTile(4, 5, 6)).rejects.toThrow(
    "Error fetching tile 4/5/6: 404 Not Found",
  );
});

test("GoogleMapTiles - bearer token auth omits key param and sends headers", async () => {
  const fetchSpy = mockTilesApi();
  const client = new GoogleMapTiles({
    token: "my-bearer-token",
    projectId: "my-project",
  });
  expect(client.apiKey).toBeUndefined();
  expect(await client.authHeaders()).toEqual({
    Authorization: "Bearer my-bearer-token",
    "X-Goog-User-Project": "my-project",
  });

  await client.createSession({
    mapType: MapType.Roadmap,
    language: "en-US",
    region: "US",
  });
  await client.getViewport(8, { north: 40, south: 30, east: -70, west: -80 });
  const abort = new AbortController();
  const tileRes = await client.fetchTile(8, 10, 20, {
    orientation: 180,
    signal: abort.signal,
  });
  expect(new Uint8Array(await tileRes.arrayBuffer())).toEqual(
    new Uint8Array([1, 2, 3]),
  );

  expect(client.tileUrlTemplate()).toBe(
    "https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=session-1",
  );
  expect(client.tileUrl(8, 10, 20)).toBe(
    "https://tile.googleapis.com/v1/2dtiles/8/10/20?session=session-1",
  );

  const [sessionUrl, sessionInit] = fetchSpy.mock.calls[0] as [
    string,
    RequestInit,
  ];
  expect(sessionUrl).toBe("https://tile.googleapis.com/v1/createSession");
  const sessionHeaders = new Headers(sessionInit.headers);
  expect(sessionHeaders.get("Content-Type")).toBe("application/json");
  expect(sessionHeaders.get("Authorization")).toBe("Bearer my-bearer-token");
  expect(sessionHeaders.get("X-Goog-User-Project")).toBe("my-project");

  const [viewportUrl, viewportInit] = fetchSpy.mock.calls[1] as [
    string,
    RequestInit,
  ];
  expect(new URL(viewportUrl).searchParams.has("key")).toBe(false);
  const viewportHeaders = new Headers(viewportInit.headers);
  expect(viewportHeaders.get("Authorization")).toBe("Bearer my-bearer-token");
  expect(viewportHeaders.get("X-Goog-User-Project")).toBe("my-project");

  const [tileUrl, tileInit] = fetchSpy.mock.calls[2] as [string, RequestInit];
  expect(tileUrl).toBe(
    "https://tile.googleapis.com/v1/2dtiles/8/10/20?session=session-1&orientation=180",
  );
  const tileHeaders = new Headers(tileInit.headers);
  expect(tileHeaders.get("Authorization")).toBe("Bearer my-bearer-token");
  expect(tileHeaders.get("X-Goog-User-Project")).toBe("my-project");
  expect(tileInit.signal).toBe(abort.signal);
});

test("GoogleMapTiles - getToken provider works across session, viewport, and tile requests", async () => {
  const fetchSpy = mockTilesApi();
  let calls = 0;
  const header = btoa(JSON.stringify({ alg: "RS256" })).replace(/=+$/, "");
  const payload = btoa(
    JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).replace(/=+$/, "");
  const jwt = `${header}.${payload}.sig`;
  const client = new GoogleMapTiles({
    getToken: () => {
      calls++;
      return jwt;
    },
  });

  await client.createSession({
    mapType: MapType.Roadmap,
    language: "en-US",
    region: "US",
  });
  await client.getViewport(4, { north: 40, south: 30, east: -70, west: -80 });
  await client.fetchTile(4, 1, 2);

  expect(calls).toBe(1);
  for (const [url, init] of fetchSpy.mock.calls) {
    expect(String(url)).not.toContain("key=");
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe(`Bearer ${jwt}`);
    expect(headers.get("X-Goog-User-Project")).toBeNull();
  }
});
