import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  const packageName = process.env.ANDROID_TWA_PACKAGE_NAME?.trim();
  const fingerprint = process.env.ANDROID_TWA_SHA256_FINGERPRINT?.trim();
  if (!packageName || !fingerprint) {
    return NextResponse.json(
      { error: "Android TWA Digital Asset Links are not configured." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  return NextResponse.json(
    [{
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: packageName,
        sha256_cert_fingerprints: [fingerprint],
      },
    }],
    { headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } }
  );
}
