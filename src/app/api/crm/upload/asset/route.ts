import { NextRequest } from "next/server";
import { directusFileResponse } from "@/lib/directus-file";

/**
 * GET /api/crm/upload/asset?id=<directus-uuid>
 *
 * Proxies a Directus asset request with the server-side static token,
 * solving the broken-image issue caused by unauthenticated <img> src tags.
 */
export async function GET(req: NextRequest) {
    return directusFileResponse(req.nextUrl.searchParams.get("id"));
}
