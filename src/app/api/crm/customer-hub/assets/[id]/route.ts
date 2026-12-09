import { NextRequest } from "next/server";
import { directusFileResponse } from "@/lib/directus-file";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    return directusFileResponse(id);
}
