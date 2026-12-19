import { ImageResponse } from "next/og";

/**
 * OpenGraph card for the public marketing pages.
 *
 * Generated at build time (no external font or image fetch), so it works on a
 * cold Render deploy without network access at request time.
 */
export const alt =
  "Ambua Nest Realty — M-Pesa rent reconciliation, commission statements and stamped receipts for Kenyan agencies";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: "linear-gradient(135deg, #143628 0%, #143628 55%, #1b4633 100%)",
          padding: "64px 72px",
          color: "#ffffff",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <div
            style={{
              width: 60,
              height: 60,
              borderRadius: 16,
              background: "#e8f2ec",
              color: "#143628",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 30,
              fontWeight: 800,
            }}
          >
            AN
          </div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <span style={{ fontSize: 26, fontWeight: 800, letterSpacing: -0.4 }}>
              Ambua Nest Realty
            </span>
            <span style={{ fontSize: 16, color: "#b9d3c6", letterSpacing: 2 }}>
              RENT &amp; M-PESA PLATFORM
            </span>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <span style={{ fontSize: 58, fontWeight: 800, lineHeight: 1.08, maxWidth: 940 }}>
            Rent, commission and stamped receipts — in one ledger.
          </span>
          <span style={{ fontSize: 24, color: "#cfe3d8", maxWidth: 900, lineHeight: 1.35 }}>
            M-Pesa reconciliation · 5%–6% commission statements · caretaker, landlord and tenant
            portals · A4 and 80mm receipts
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 14,
              background: "#e8f2ec",
              color: "#143628",
              padding: "14px 22px",
              borderRadius: 999,
              fontSize: 22,
              fontWeight: 800,
            }}
          >
            30-day free trial · no card required
          </div>
          <span style={{ fontSize: 18, color: "#9fbdb0" }}>
            ambua-nest-rent-system.onrender.com
          </span>
        </div>
      </div>
    ),
    size
  );
}
