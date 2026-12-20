import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json(
    {
      serverNowUnixMs: Date.now(),
    },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
