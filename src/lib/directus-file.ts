// Safe access to Directus files from the website's server.
//
// Routes that hand out Directus files use the server's DIRECTUS_STATIC_TOKEN. Whatever a caller sends must therefore
// never become part of the Directus address as-is: a value such as "../items/user" or "http://other.host/" would let a
// caller read any Directus data with the server's token, or send that token to another server. Everything here accepts
// only a real Directus file id and only ever asks Directus for /assets/<file id>.
import { NextResponse } from "next/server";

const FILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Directus /assets options that only change how the file is delivered (download, image size and format).
const ALLOWED_FILE_OPTIONS = ["download", "width", "height", "fit", "quality", "format", "key"];

// Response headers worth passing on to the browser; everything else Directus sends is dropped.
const PASSED_HEADERS = ["content-type", "content-disposition", "content-length", "etag", "last-modified"];

function directusBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_API_BASE_URL || "").replace(/\/+$/, "");
}

/** True only for a Directus file id (a UUID such as 21b60837-5e2e-4bc7-9b54-ad8ced33df4b). */
export function isDirectusFileId(value: unknown): value is string {
  return typeof value === "string" && FILE_ID.test(value);
}

/**
 * Reads a file id from the forms pages store: the bare id, "/assets/<id>" or "assets/<id>" (with or without options),
 * or the full address of the configured Directus followed by /assets/<id>. Anything else gives null.
 */
export function directusFileIdFromPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (FILE_ID.test(raw)) return raw;

  const relative = raw.match(/^\/?assets\/([^/?#]+)(?:[?#].*)?$/);
  if (relative) return isDirectusFileId(relative[1]) ? relative[1] : null;

  if (!/^https?:\/\//i.test(raw)) return null;
  const base = directusBaseUrl();
  if (!base) return null;
  try {
    const given = new URL(raw);
    const expected = new URL(base);
    if (given.origin !== expected.origin) return null;
    const prefix = `${expected.pathname.replace(/\/+$/, "")}/assets/`;
    if (!given.pathname.startsWith(prefix)) return null;
    const id = given.pathname.slice(prefix.length);
    return isDirectusFileId(id) ? id : null;
  } catch {
    return null;
  }
}

/** The Directus address of a file, keeping only the allowed delivery options. Throws for anything but a file id. */
export function directusFileUrl(id: string, options?: URLSearchParams): string {
  if (!isDirectusFileId(id)) throw new Error("Not a Directus file id");
  const query = new URLSearchParams();
  for (const key of ALLOWED_FILE_OPTIONS) {
    const value = options?.get(key);
    if (value !== null && value !== undefined) query.set(key, value);
  }
  const suffix = query.toString();
  return `${directusBaseUrl()}/assets/${encodeURIComponent(id)}${suffix ? `?${suffix}` : ""}`;
}

/**
 * Fetches a Directus file with the server's token and hands it to the browser as a stream.
 * A bad id gets 400 without calling Directus; a file Directus refuses or does not have gets 404 (its details are not
 * passed on); the browser may keep the file for an hour, but only in its own cache (private).
 */
export async function directusFileResponse(
  id: string | null | undefined,
  options?: URLSearchParams,
): Promise<NextResponse> {
  if (!isDirectusFileId(id)) {
    return NextResponse.json({ error: "A valid file id is required" }, { status: 400 });
  }
  const token = process.env.DIRECTUS_STATIC_TOKEN;
  if (!directusBaseUrl() || !token) {
    return NextResponse.json({ error: "Server configuration error" }, { status: 500 });
  }

  try {
    const directusRes = await fetch(directusFileUrl(id, options), {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (!directusRes.ok || !directusRes.body) {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }

    const headers = new Headers({ "Cache-Control": "private, max-age=3600" });
    for (const name of PASSED_HEADERS) {
      const value = directusRes.headers.get(name);
      if (value) headers.set(name, value);
    }
    if (!headers.has("content-type")) headers.set("content-type", "application/octet-stream");
    return new NextResponse(directusRes.body, { status: 200, headers });
  } catch (error: unknown) {
    console.error("[directus-file] fetch failed:", error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: "Could not load the file" }, { status: 502 });
  }
}
