import { afterEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { AuthManager, decodeJwtExpiry } from "./auth.ts";

/** Encodes bytes or a UTF-8 string as unpadded base64url. */
function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** Builds a synthetic unsigned JWT with the given payload. */
function makeJwt(payload: object): string {
  const header = toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = toBase64Url(JSON.stringify(payload));
  return `${header}.${body}.sig`;
}

function advance(ms: number) {
  setSystemTime(new Date(Date.now() + ms));
}

function mockFetch(handler: (url: string, init?: RequestInit) => Response) {
  return spyOn(globalThis, "fetch").mockImplementation(((
    input: string,
    init?: RequestInit,
  ) => Promise.resolve(handler(input, init))) as unknown as typeof fetch);
}

afterEach(() => {
  mock.restore();
  setSystemTime();
});

test("decodeJwtExpiry - reads numeric exp claim in milliseconds", () => {
  const expSeconds = 1_800_000_000;
  expect(decodeJwtExpiry(makeJwt({ exp: expSeconds }))).toBe(expSeconds * 1000);
});

test("decodeJwtExpiry - handles base64url chars, no padding, and UTF-8 payloads", () => {
  const expSeconds = 1_800_000_123;
  // Choose a UTF-8 string whose base64url encoding exercises `-` or `_` and avoids `=`.
  const payload = { sub: "café??>>~~??>>~~", exp: expSeconds };
  const token = makeJwt(payload);
  const bodyPart = token.split(".")[1];
  expect(bodyPart).not.toContain("=");
  expect(bodyPart).toMatch(/[-_]/);
  expect(decodeJwtExpiry(token)).toBe(expSeconds * 1000);
});

test("decodeJwtExpiry - returns undefined for opaque or malformed tokens", () => {
  expect(decodeJwtExpiry("ya29.a0AfH6SMBx-opaque-token")).toBeUndefined();
  expect(decodeJwtExpiry("one.two")).toBeUndefined();
  expect(decodeJwtExpiry("one.two.three.four")).toBeUndefined();
  expect(decodeJwtExpiry("a..c")).toBeUndefined();
  expect(decodeJwtExpiry("a.not+base64!.c")).toBeUndefined();
  expect(decodeJwtExpiry(`a.${toBase64Url("not-json")}.c`)).toBeUndefined();
  expect(decodeJwtExpiry(makeJwt({ iss: "no-exp" }))).toBeUndefined();
  expect(decodeJwtExpiry(makeJwt({ exp: "1800000000" }))).toBeUndefined();
});

test("AuthManager - string and { apiKey } forms use apiKey mode", async () => {
  const fromString = new AuthManager("key-1");
  const fromObject = new AuthManager({ apiKey: "key-2" });

  expect(fromString.mode).toBe("apiKey");
  expect(fromString.apiKey).toBe("key-1");
  expect(fromString.canRefresh).toBe(false);
  expect(await fromString.headers()).toEqual({});

  expect(fromObject.mode).toBe("apiKey");
  expect(fromObject.apiKey).toBe("key-2");
  expect(fromObject.canRefresh).toBe(false);
  expect(await fromObject.headers()).toEqual({});
});

test("AuthManager - static bearer token trims whitespace and sends optional projectId", async () => {
  const plain = new AuthManager({ token: "  static-tok \n" });
  expect(plain.mode).toBe("bearer");
  expect(plain.apiKey).toBeUndefined();
  expect(plain.canRefresh).toBe(false);
  expect(await plain.headers()).toEqual({
    Authorization: "Bearer static-tok",
  });

  const withProject = new AuthManager({
    token: "tok",
    projectId: "  my-gcp-project  ",
  });
  expect(await withProject.headers()).toEqual({
    Authorization: "Bearer tok",
    "X-Goog-User-Project": "my-gcp-project",
  });

  const withBlankProject = new AuthManager({ token: "tok", projectId: "   " });
  expect(await withBlankProject.headers()).toEqual({
    Authorization: "Bearer tok",
  });
});

test("AuthManager - caches JWT strings and refreshes proactively", async () => {
  setSystemTime(new Date("2026-01-01T00:00:00Z"));
  let calls = 0;
  const auth = new AuthManager({
    getToken: () => {
      calls++;
      return makeJwt({
        jti: calls,
        exp: Math.floor(Date.now() / 1000) + 30 * 60,
      });
    },
  });

  const first = await auth.headers();
  advance(28 * 60 * 1000); // 2 minutes left: outside 60s margin
  const second = await auth.headers();
  advance(90 * 1000); // 30 seconds left: inside 60s margin
  const third = await auth.headers();

  expect(calls).toBe(2);
  expect(second).toEqual(first);
  expect(third).not.toEqual(first);
});

test("AuthManager - caps refresh margin at half lifetime for short-lived JWTs", async () => {
  setSystemTime(new Date("2026-01-01T00:00:00Z"));
  let calls = 0;
  const auth = new AuthManager(
    {
      getToken: () => {
        calls++;
        return makeJwt({
          jti: calls,
          exp: Math.floor(Date.now() / 1000) + 30,
        });
      },
    },
    60_000,
  );

  const first = await auth.headers();
  advance(10_000); // 20s left > half of 30s (15s)
  const second = await auth.headers();
  advance(6_000); // 14s left < 15s: refresh
  const third = await auth.headers();

  expect(calls).toBe(2);
  expect(second).toEqual(first);
  expect(third).not.toEqual(first);
});

test("AuthManager - caches explicit { token, expiresAt } for Date and ms values", async () => {
  setSystemTime(new Date("2026-01-01T00:00:00Z"));
  let dateCalls = 0;
  const withDate = new AuthManager({
    getToken: () => {
      dateCalls++;
      return {
        token: `opaque-date-${dateCalls}`,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      };
    },
  });

  expect((await withDate.headers()).Authorization).toBe("Bearer opaque-date-1");
  advance(8 * 60 * 1000);
  expect((await withDate.headers()).Authorization).toBe("Bearer opaque-date-1");
  advance(90 * 1000);
  expect((await withDate.headers()).Authorization).toBe("Bearer opaque-date-2");
  expect(dateCalls).toBe(2);

  let msCalls = 0;
  const withMs = new AuthManager({
    getToken: () => {
      msCalls++;
      return {
        token: `opaque-ms-${msCalls}`,
        expiresAt: Date.now() + 5 * 60 * 1000,
      };
    },
  });

  expect((await withMs.headers()).Authorization).toBe("Bearer opaque-ms-1");
  advance(3 * 60 * 1000);
  expect((await withMs.headers()).Authorization).toBe("Bearer opaque-ms-1");
  advance(90 * 1000);
  expect((await withMs.headers()).Authorization).toBe("Bearer opaque-ms-2");
  expect(msCalls).toBe(2);
});

test("AuthManager - opaque tokens without expiresAt are not cached across sequential calls", async () => {
  let calls = 0;
  const auth = new AuthManager({
    getToken: () => {
      calls++;
      return `ya29.opaque-${calls}`;
    },
  });

  expect((await auth.headers()).Authorization).toBe("Bearer ya29.opaque-1");
  expect((await auth.headers()).Authorization).toBe("Bearer ya29.opaque-2");
  expect(calls).toBe(2);
});

test("AuthManager - deduplicates concurrent in-flight getToken calls (JWT and opaque)", async () => {
  let releaseOpaque!: (token: string) => void;
  let opaqueCalls = 0;
  const opaqueAuth = new AuthManager({
    getToken: () => {
      opaqueCalls++;
      return new Promise<string>((resolve) => {
        releaseOpaque = resolve;
      });
    },
  });

  const p1 = opaqueAuth.headers();
  const p2 = opaqueAuth.headers();
  const p3 = opaqueAuth.headers();
  releaseOpaque("ya29.shared");

  const results = await Promise.all([p1, p2, p3]);
  expect(opaqueCalls).toBe(1);
  for (const h of results) {
    expect(h.Authorization).toBe("Bearer ya29.shared");
  }

  let releaseJwt!: (token: string) => void;
  let jwtCalls = 0;
  const jwt = makeJwt({ exp: Math.floor(Date.now() / 1000) + 600 });
  const jwtAuth = new AuthManager({
    getToken: () => {
      jwtCalls++;
      return new Promise<string>((resolve) => {
        releaseJwt = resolve;
      });
    },
  });

  const j1 = jwtAuth.headers();
  const j2 = jwtAuth.headers();
  releaseJwt(jwt);

  const jwtResults = await Promise.all([j1, j2]);
  expect(jwtCalls).toBe(1);
  expect(jwtResults[0].Authorization).toBe(`Bearer ${jwt}`);
  expect(jwtResults[1].Authorization).toBe(`Bearer ${jwt}`);
});

test("AuthManager - rejected or empty getToken propagates as-is and is not cached", async () => {
  const boom = new Error("token backend down");
  let call = 0;
  const auth = new AuthManager({
    getToken: () => {
      call++;
      if (call === 1) throw boom;
      if (call === 2) return Promise.reject(boom);
      if (call === 3) return "   ";
      return "ya29.recovered";
    },
  });

  await expect(auth.headers()).rejects.toBe(boom);
  await expect(auth.headers()).rejects.toBe(boom);
  await expect(auth.headers()).rejects.toThrow("empty token");
  expect((await auth.headers()).Authorization).toBe("Bearer ya29.recovered");
});

test("AuthManager - retries once on non-session 401 for cached token", async () => {
  let tokenCalls = 0;
  const jwt1 = makeJwt({
    jti: 1,
    exp: Math.floor(Date.now() / 1000) + 30 * 60,
  });
  const jwt2 = makeJwt({
    jti: 2,
    exp: Math.floor(Date.now() / 1000) + 30 * 60,
  });
  const auth = new AuthManager({
    getToken: () => {
      tokenCalls++;
      return tokenCalls === 1 ? jwt1 : jwt2;
    },
  });

  const fetchSpy = mockFetch((_url, init) => {
    const header = new Headers(init?.headers).get("Authorization");
    if (header === `Bearer ${jwt1}`) {
      // Exact payload returned by live tile.googleapis.com (shares
      // reason: "authError" and location: "Authorization" with INVALID_SESSION).
      return Response.json(
        {
          error: {
            code: 401,
            message:
              "Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential. See https://developers.google.com/identity/sign-in/web/devconsole-project.",
            errors: [
              {
                message: "Invalid Credentials",
                domain: "global",
                reason: "authError",
                location: "Authorization",
                locationType: "header",
              },
            ],
            status: "UNAUTHENTICATED",
          },
        },
        { status: 401 },
      );
    }
    return Response.json({ ok: true });
  });

  const res = await auth.fetch("https://tile.googleapis.com/v1/2dtiles/0/0/0");
  expect(res.status).toBe(200);
  expect(tokenCalls).toBe(2);
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

test("AuthManager - concurrent 401s with same stale token trigger only one refresh", async () => {
  let tokenCalls = 0;
  const jwt1 = makeJwt({
    jti: 1,
    exp: Math.floor(Date.now() / 1000) + 30 * 60,
  });
  const jwt2 = makeJwt({
    jti: 2,
    exp: Math.floor(Date.now() / 1000) + 30 * 60,
  });
  let resolveRefresh!: (token: string) => void;
  const auth = new AuthManager({
    getToken: () => {
      tokenCalls++;
      if (tokenCalls === 1) return jwt1;
      return new Promise<string>((resolve) => {
        resolveRefresh = resolve;
      });
    },
  });

  // Prime cache with jwt1.
  expect((await auth.headers()).Authorization).toBe(`Bearer ${jwt1}`);

  mockFetch((_url, init) => {
    const header = new Headers(init?.headers).get("Authorization");
    if (header === `Bearer ${jwt1}`) {
      return Response.json(
        { error: { code: 401, message: "Request had invalid auth." } },
        { status: 401 },
      );
    }
    return Response.json({ ok: true });
  });

  const p1 = auth.fetch("https://tile.googleapis.com/v1/2dtiles/0/0/0");
  const p2 = auth.fetch("https://tile.googleapis.com/v1/2dtiles/0/0/1");
  // Wait a tick for both 401 responses to trigger refresh.
  await new Promise((r) => setTimeout(r, 10));
  expect(tokenCalls).toBe(2);
  resolveRefresh(jwt2);

  const [r1, r2] = await Promise.all([p1, p2]);
  expect(r1.status).toBe(200);
  expect(r2.status).toBe(200);
  expect(tokenCalls).toBe(2);
  // Subsequent request reuses jwt2 (CAS did not wipe it).
  expect((await auth.headers()).Authorization).toBe(`Bearer ${jwt2}`);
  expect(tokenCalls).toBe(2);
});

test("AuthManager - retry returning 401 does not loop", async () => {
  let tokenCalls = 0;
  const auth = new AuthManager({
    getToken: () => {
      tokenCalls++;
      return makeJwt({
        jti: tokenCalls,
        exp: Math.floor(Date.now() / 1000) + 30 * 60,
      });
    },
  });

  const fetchSpy = mockFetch(() =>
    Response.json(
      { error: { code: 401, message: "Still unauthorized" } },
      { status: 401 },
    ),
  );

  const res = await auth.fetch("https://tile.googleapis.com/v1/2dtiles/0/0/0");
  expect(res.status).toBe(401);
  expect(tokenCalls).toBe(2);
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});

test("AuthManager - session 401 does not invalidate or re-mint token", async () => {
  let tokenCalls = 0;
  const jwt = makeJwt({ exp: Math.floor(Date.now() / 1000) + 30 * 60 });
  const auth = new AuthManager({
    getToken: () => {
      tokenCalls++;
      return jwt;
    },
  });

  const fetchSpy = mockFetch(() =>
    Response.json(
      {
        error: {
          code: 401,
          message:
            '"session" URL parameter is invalid. Generate a new session token using /createSession',
        },
      },
      { status: 401 },
    ),
  );

  const res = await auth.fetch("https://tile.googleapis.com/v1/2dtiles/0/0/0");
  expect(res.status).toBe(401);
  expect(tokenCalls).toBe(1);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect((await auth.headers()).Authorization).toBe(`Bearer ${jwt}`);
  expect(tokenCalls).toBe(1);
});

test("AuthManager - static and opaque tokens do not retry on 401", async () => {
  const staticAuth = new AuthManager({ token: "static-tok" });
  const staticSpy = mockFetch(() =>
    Response.json(
      { error: { code: 401, message: "Expired" } },
      { status: 401 },
    ),
  );
  const staticRes = await staticAuth.fetch(
    "https://tile.googleapis.com/v1/2dtiles/0/0/0",
  );
  expect(staticRes.status).toBe(401);
  expect(staticSpy).toHaveBeenCalledTimes(1);

  mock.restore();
  let opaqueCalls = 0;
  const opaqueAuth = new AuthManager({
    getToken: () => {
      opaqueCalls++;
      return `ya29.opaque-${opaqueCalls}`;
    },
  });
  const opaqueSpy = mockFetch(() =>
    Response.json(
      { error: { code: 401, message: "Expired" } },
      { status: 401 },
    ),
  );
  const opaqueRes = await opaqueAuth.fetch(
    "https://tile.googleapis.com/v1/2dtiles/0/0/0",
  );
  expect(opaqueRes.status).toBe(401);
  expect(opaqueCalls).toBe(1);
  expect(opaqueSpy).toHaveBeenCalledTimes(1);
});

test("AuthManager - aborted tile signal does not cancel shared getToken or retry", async () => {
  let releaseToken!: (token: string) => void;
  let tokenCalls = 0;
  const jwt = makeJwt({ exp: Math.floor(Date.now() / 1000) + 30 * 60 });
  const auth = new AuthManager({
    getToken: () => {
      tokenCalls++;
      return new Promise<string>((resolve) => {
        releaseToken = resolve;
      });
    },
  });

  const controller = new AbortController();
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(((
    _url: string,
    init?: RequestInit,
  ) => {
    if (init?.signal?.aborted) {
      return Promise.resolve(
        Response.json(
          { error: { code: 401, message: "Expired" } },
          { status: 401 },
        ),
      );
    }
    return Promise.resolve(Response.json({ ok: true }));
  }) as unknown as typeof fetch);

  const cancelled = auth.fetch("https://tile.googleapis.com/v1/2dtiles/0/0/0", {
    signal: controller.signal,
  });
  const sibling = auth.fetch("https://tile.googleapis.com/v1/2dtiles/0/0/1");

  controller.abort();
  releaseToken(jwt);

  const [cancelledRes, siblingRes] = await Promise.all([cancelled, sibling]);
  expect(cancelledRes.status).toBe(401);
  expect(siblingRes.status).toBe(200);
  expect(tokenCalls).toBe(1);
  expect(fetchSpy).toHaveBeenCalledTimes(2);
});
