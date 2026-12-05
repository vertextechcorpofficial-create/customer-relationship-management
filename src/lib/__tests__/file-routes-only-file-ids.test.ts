// Run: npm test  (or: node --experimental-test-module-mocks --import ./scripts/node-test-hooks.mjs --test src/lib/__tests__/file-routes-only-file-ids.test.ts)
// The routes that hand out Directus files must only ever ask Directus for /assets/<file id>, with the server's token.
// Each route is called directly; Directus is replaced by a fake fetch that records every call, so no network is used.
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { NextRequest } from "next/server";

const DIRECTUS = "http://directus.test";
const TOKEN = "static-test-token";
process.env.NEXT_PUBLIC_API_BASE_URL = DIRECTUS;
process.env.DIRECTUS_STATIC_TOKEN = TOKEN;

const FILE_ID = "21b60837-5e2e-4bc7-9b54-ad8ced33df4b";

// Values a caller could send instead of a file id: path tricks into other Directus addresses, other servers, junk.
const TRICKS = [
  "../items/subsystems?limit=0",
  `${FILE_ID}/../../items/user`,
  "../../users/me",
  "http://evil.test/steal",
  "/items/user",
  "not-a-file-id",
];

type Call = { url: string; authorization: string | null };
const calls: Call[] = [];
const originalFetch = globalThis.fetch;

type Handler = (req: NextRequest, ctx?: unknown) => Promise<Response>;
type RouteCase = {
  name: string;
  load: () => Promise<Handler>;
  // Builds the request (and route context) that asks this route for `value`.
  request: (value: string) => { req: NextRequest; ctx?: unknown };
};

const site = (path: string) => new NextRequest(`http://site.test${path}`);
const byQuery = (path: string, key = "id", extra = "") => (value: string) => ({
  req: site(`${path}?${key}=${encodeURIComponent(value)}${extra}`),
});
const byParam = (path: string) => (value: string) => ({
  req: site(`${path}/${encodeURIComponent(value)}`),
  ctx: { params: Promise.resolve({ id: value }) },
});

const ROUTES: RouteCase[] = [
  {
    name: "GET /api/crm/customer-hub/assets/[id]",
    load: async () => (await import("@/app/api/crm/customer-hub/assets/[id]/route")).GET as Handler,
    request: byParam("/api/crm/customer-hub/assets"),
  },
  { name: "GET /api/crm/upload/asset", load: async () => (await import("@/app/api/crm/upload/asset/route")).GET as Handler, request: byQuery("/api/crm/upload/asset") },
  {
    name: "GET /api/crm/customer-hub/callsheet/file",
    load: async () => (await import("@/app/api/crm/customer-hub/callsheet/file/route")).GET as Handler,
    request: byQuery("/api/crm/customer-hub/callsheet/file", "id", "&raw=true"),
  },
  {
    name: "GET /api/crm/customer-hub/salesman-callsheet/file",
    load: async () => (await import("@/app/api/crm/customer-hub/salesman-callsheet/file/route")).GET as Handler,
    request: byQuery("/api/crm/customer-hub/salesman-callsheet/file", "id", "&raw=true"),
  },
  {
    name: "GET /api/crm/customer-hub/stock-purchase?type=asset",
    load: async () => (await import("@/app/api/crm/customer-hub/stock-purchase/route")).GET as Handler,
    request: (value) => ({ req: site(`/api/crm/customer-hub/stock-purchase?type=asset&id=${encodeURIComponent(value)}`) }),
  },
  {
    name: "GET /api/crm/site-sales-management/dealer-sales-invoice?type=asset",
    load: async () => (await import("@/app/api/crm/site-sales-management/dealer-sales-invoice/route")).GET as Handler,
    request: (value) => ({ req: site(`/api/crm/site-sales-management/dealer-sales-invoice?type=asset&id=${encodeURIComponent(value)}`) }),
  },
];

before(async () => {
  // The ER routes read the sign-in cookie through next/headers; outside Next there is no request scope, so it is faked.
  mock.module("next/headers", {
    namedExports: { cookies: async () => ({ get: () => ({ value: "signed-in-user-token" }) }) },
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, authorization: new Headers(init?.headers).get("authorization") });
    if (url.includes("/assets/")) return new Response("file-bytes", { status: 200, headers: { "content-type": "image/png" } });
    return Response.json({ data: [] });
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = originalFetch;
});

beforeEach(() => {
  calls.length = 0;
});

for (const route of ROUTES) {
  test(`${route.name}: refuses anything that is not a file id, without calling Directus`, async () => {
    const handler = await route.load();   // loaded per test, so one missing route cannot hide the others
    for (const value of TRICKS) {
      calls.length = 0;
      const { req, ctx } = route.request(value);
      const res = await handler(req, ctx);
      assert.equal(
        calls.length,
        0,
        `"${value}" made the route call: ${calls.map((c) => c.url).join(", ")}`,
      );
      assert.equal(res.status, 400, `"${value}" should be refused with 400, got ${res.status}`);
    }
  });

  test(`${route.name}: a real file id is fetched from /assets/<id> with the server token`, async () => {
    const handler = await route.load();   // loaded per test, so one missing route cannot hide the others
    const { req, ctx } = route.request(FILE_ID);
    const res = await handler(req, ctx);
    assert.equal(res.status, 200);
    const fileCalls = calls.filter((c) => c.url.startsWith(`${DIRECTUS}/assets/`));
    assert.equal(fileCalls.length, 1, `expected one file fetch, got: ${calls.map((c) => c.url).join(", ")}`);
    assert.match(fileCalls[0].url, new RegExp(`^${DIRECTUS}/assets/${FILE_ID}(\\?|$)`));
    assert.equal(fileCalls[0].authorization, `Bearer ${TOKEN}`);
    // The server token never goes anywhere but this Directus.
    for (const c of calls) if (c.authorization) assert.ok(c.url.startsWith(`${DIRECTUS}/`), `token sent to ${c.url}`);
  });
}
