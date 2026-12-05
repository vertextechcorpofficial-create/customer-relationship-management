// Run: npm test  (or: node --experimental-test-module-mocks --import ./scripts/node-test-hooks.mjs --test src/lib/__tests__/directus-file.test.ts)
// The shared helper behind the website's file routes: it only ever asks Directus for /assets/<file id>.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

const DIRECTUS = "http://directus.test/vos";          // a gateway-style address with a path, as some companies use
process.env.NEXT_PUBLIC_API_BASE_URL = DIRECTUS;
process.env.DIRECTUS_STATIC_TOKEN = "static-test-token";

const FILE_ID = "21b60837-5e2e-4bc7-9b54-ad8ced33df4b";

type Helper = typeof import("../directus-file");
let helper: Helper;
const calls: { url: string; authorization: string | null }[] = [];
let directusStatus = 200;
const originalFetch = globalThis.fetch;

before(async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, authorization: new Headers(init?.headers).get("authorization") });
    if (directusStatus !== 200) return new Response("{\"errors\":[{\"message\":\"secret detail\"}]}", { status: directusStatus });
    return new Response("file-bytes", {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": "inline; filename=\"memo.pdf\"",
        "content-length": "10",
        "cache-control": "public, max-age=31536000",
        "x-powered-by": "Directus",
      },
    });
  }) as typeof fetch;
  helper = await import("../directus-file");
});

after(() => {
  globalThis.fetch = originalFetch;
});

beforeEach(() => {
  calls.length = 0;
  directusStatus = 200;
});

test("isDirectusFileId accepts only Directus file ids", () => {
  assert.equal(helper.isDirectusFileId(FILE_ID), true);
  assert.equal(helper.isDirectusFileId(FILE_ID.toUpperCase()), true);
  for (const bad of ["", "abc", "../items/user", `${FILE_ID}/../../items/user`, `${FILE_ID}?x=1`, ` ${FILE_ID}`, null, undefined, 42]) {
    assert.equal(helper.isDirectusFileId(bad), false, `${String(bad)} must not count as a file id`);
  }
});

test("directusFileIdFromPath reads a file id from the forms the pages store, and nothing else", () => {
  assert.equal(helper.directusFileIdFromPath(FILE_ID), FILE_ID);
  assert.equal(helper.directusFileIdFromPath(`/assets/${FILE_ID}`), FILE_ID);
  assert.equal(helper.directusFileIdFromPath(`assets/${FILE_ID}`), FILE_ID);
  assert.equal(helper.directusFileIdFromPath(`/assets/${FILE_ID}?download`), FILE_ID);
  assert.equal(helper.directusFileIdFromPath(`${DIRECTUS}/assets/${FILE_ID}`), FILE_ID);
  for (const bad of [
    "http://evil.test/steal",
    `http://directus.test.evil.test/vos/assets/${FILE_ID}`,
    `http://directus.test/other/assets/${FILE_ID}`,
    `${DIRECTUS}/assets/${FILE_ID}/../../items/user`,
    `${DIRECTUS}/items/user`,
    "/items/user",
    "/assets/../items/user",
    "",
  ]) {
    assert.equal(helper.directusFileIdFromPath(bad), null, `"${bad}" must not give a file id`);
  }
});

test("directusFileResponse refuses a bad id with 400 and never calls Directus", async () => {
  for (const bad of ["../items/subsystems?limit=0", "http://evil.test/x", null, ""]) {
    const res = await helper.directusFileResponse(bad);
    assert.equal(res.status, 400);
  }
  assert.equal(calls.length, 0);
});

test("directusFileResponse fetches /assets/<id> with the server token and passes only safe options", async () => {
  const query = new URLSearchParams({ download: "", width: "200", fields: "*.*", access_token: "x", filter: "y" });
  const res = await helper.directusFileResponse(FILE_ID, query);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  const sent = new URL(calls[0].url);
  assert.equal(`${sent.origin}${sent.pathname}`, `${DIRECTUS}/assets/${FILE_ID}`);
  assert.deepEqual([...sent.searchParams.keys()].sort(), ["download", "width"]);
  assert.equal(calls[0].authorization, "Bearer static-test-token");
  assert.equal(await res.text(), "file-bytes");
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.equal(res.headers.get("content-disposition"), "inline; filename=\"memo.pdf\"");
  assert.equal(res.headers.get("cache-control"), "private, max-age=3600");
  assert.equal(res.headers.get("x-powered-by"), null);
});

test("directusFileResponse turns a Directus refusal into 404 without passing its details on", async () => {
  directusStatus = 403;
  const res = await helper.directusFileResponse(FILE_ID);
  assert.equal(res.status, 404);
  assert.doesNotMatch(await res.text(), /secret detail/);
});

test("directusFileUrl refuses a bad id instead of building an address", () => {
  assert.equal(helper.directusFileUrl(FILE_ID), `${DIRECTUS}/assets/${FILE_ID}`);
  assert.throws(() => helper.directusFileUrl("../items/user"));
});
