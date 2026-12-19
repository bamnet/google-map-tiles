// Checks that the library loads and works on Node, not just Bun.
// Run with: node --experimental-transform-types scripts/node_smoke.mjs
import assert from "node:assert/strict";

const requests = [];
globalThis.fetch = async (url, init) => {
  requests.push({ url: String(url), headers: new Headers(init?.headers) });
  if (String(url).includes("/v1/2dtiles/")) {
    return new Response(new Uint8Array([1, 2, 3]));
  }
  return Response.json({
    session: "mock-session",
    expiry: "1792807483",
    tileWidth: 256,
    tileHeight: 256,
    imageFormat: "png",
  });
};

for (const entry of ["../core.ts", "../mod.ts"]) {
  const { createGoogleStyle, GoogleMapTiles } = await import(entry);
  const { style, expiresAt } = await createGoogleStyle("key", {
    mapType: "roadmap",
    language: "en-US",
    region: "US",
  });
  assert.match(
    style.sources["google-map-tiles"].tiles[0],
    /session=mock-session/,
  );
  assert.equal(expiresAt.getTime(), 1792807483 * 1000);

  requests.length = 0;
  const client = new GoogleMapTiles({ token: "mock-jwt" });
  await client.createSession({
    mapType: "roadmap",
    language: "en-US",
    region: "US",
  });
  const tile = await client.fetchTile(1, 2, 3);
  assert.equal((await tile.arrayBuffer()).byteLength, 3);
  assert.equal(requests.length, 2);
  for (const req of requests) {
    assert.ok(!req.url.includes("key="));
    assert.equal(req.headers.get("Authorization"), "Bearer mock-jwt");
  }
  console.log(`${entry}: ok`);
}
