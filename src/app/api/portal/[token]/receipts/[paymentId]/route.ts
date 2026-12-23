import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { agencies, payments, plots, tenants } from "@/db/schema";
import { resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";
import { formatKES, formatPeriodLabel } from "@/lib/format";

export const dynamic = "force-dynamic";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function row(label: string, value: string): string {
  if (!value) return "";
  return `<tr><td style="padding:4px 10px 4px 0;color:#64748b;font-size:12px">${label}</td><td style="padding:4px 0;font-size:12px;font-weight:600;color:#0f172a">${escapeHtml(value)}</td></tr>`;
}

/**
 * GET /api/portal/[token]/receipts/[paymentId]
 *
 * One-click download of a tenant's OWN Stage-3 (final-approved, landlord-
 * signed/stamped) receipt. The tenancy is derived from the validated tenant
 * token — a payment belonging to anyone else returns 404, and a payment that
 * has not reached Stage 3 returns 403 (provisional receipts stay in the
 * agency console). `?download=1` forces an attachment download.
 *
 * The printable `/print/receipt/[id]` page stays session-only; this endpoint
 * is the token-scoped equivalent so tenants never need a console login.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string; paymentId: string }> }
) {
  return withDatabaseReady(async () => {
    const { token, paymentId } = await params;
    const resolved = await resolvePortalLinkWithRateLimit(request, token);
    if (!resolved.ok) return resolved.response;

    const { link, role, tenantId: boundTenantId } = resolved.value;
    if (role !== "tenant" || !boundTenantId) {
      return Response.json(
        { error: "Receipts are only available on tenant portal links.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const cleanId = (paymentId ?? "").trim().slice(0, 120);
    if (!cleanId) {
      return Response.json(
        { error: "Receipt not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const [found] = await db
      .select({ payment: payments, tenant: tenants, plot: plots, agency: agencies })
      .from(payments)
      .leftJoin(tenants, eq(payments.tenantId, tenants.id))
      .leftJoin(plots, eq(payments.plotId, plots.id))
      .leftJoin(agencies, eq(payments.agencyId, agencies.id))
      .where(
        and(
          eq(payments.id, cleanId),
          eq(payments.agencyId, link.agencyId),
          eq(payments.tenantId, boundTenantId)
        )
      )
      .limit(1);

    if (!found?.payment) {
      return Response.json(
        { error: "Receipt not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const payment = found.payment;
    if (payment.approvalStage !== "final_approved") {
      return Response.json(
        {
          error:
            "This payment is not yet at Stage 3 (final landlord-signed/stamped). The stamped receipt will appear here once the agency completes the final approval.",
          code: "NOT_FINAL",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const agencyName =
      found.agency?.displayName || found.agency?.name || "Ambua Nest Realty";
    const amount = Number(payment.amount) || 0;
    const rentAmount = Number(payment.rentAmount) || 0;
    const waterAmount = Number(payment.waterAmount) || 0;
    const powerAmount = Number(payment.powerAmount) || 0;
    const depositAmount = Number(payment.depositAmount) || 0;
    const signature = (payment.landlordSignatureSnapshot || payment.agencySignatureSnapshot || "").trim();
    const signerName =
      (payment.landlordSignedByName || payment.agencySignerName || "").trim() ||
      (payment.stage3By || "").trim();
    const stampLine = [
      payment.stage1At ? `1 · ${payment.stage1By || "Caretaker"} ${payment.stage1At}` : "",
      payment.stage2At ? `2 · ${payment.stage2By || "Agency"} ${payment.stage2At}` : "",
      payment.stage3At ? `3 · ${payment.stage3By || "Final"} ${payment.stage3At}` : "",
    ]
      .filter(Boolean)
      .join("  ·  ");

    const signatureHtml = signature.startsWith("data:image/")
      ? `<img src="${escapeHtml(signature)}" alt="Signature" style="max-height:72px;border:1px solid #e2e8f0;border-radius:8px;padding:4px;background:#fff" />`
      : signature
        ? `<span style="font-family:cursive;font-size:20px;color:#064e3b">${escapeHtml(signature)}</span>`
        : "";

    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Rent Receipt ${escapeHtml(payment.mpesaCode || payment.id)}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f8fafc;margin:0;padding:24px;color:#0f172a}.sheet{max-width:640px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px}h1{font-size:20px;margin:0}.sub{color:#64748b;font-size:12px;margin-top:4px}.amount{font-size:28px;font-weight:800;color:#064e3b;margin:16px 0 4px}table{border-collapse:collapse;width:100%}.stamp{display:inline-block;border:2px solid #064e3b;color:#064e3b;border-radius:8px;padding:6px 12px;font-weight:800;letter-spacing:.08em;font-size:12px;transform:rotate(-3deg);margin-top:16px}.foot{margin-top:24px;border-top:1px dashed #cbd5e1;padding-top:12px;color:#94a3b8;font-size:11px}button{background:#064e3b;color:#fff;border:0;border-radius:10px;padding:10px 16px;font-weight:700;cursor:pointer}@media print{body{background:#fff;padding:0}.no-print{display:none}.sheet{border:0}}</style>
</head><body><main class="sheet">
<p style="margin:0;font-size:11px;font-weight:700;letter-spacing:.12em;color:#047857">OFFICIAL RENT RECEIPT — STAGE 3 FINAL</p>
<h1>${escapeHtml(agencyName)}</h1>
<p class="sub">${escapeHtml(found.plot?.name ?? "")}${found.tenant?.unitNumber ? ` · Unit ${escapeHtml(found.tenant.unitNumber)}` : ""}</p>
<p class="amount">${escapeHtml(formatKES(amount))}</p>
<table>
${row("Received from", found.tenant?.fullName ?? "")}
${row("Payment date", payment.paymentDate)}
${row("Billing period", formatPeriodLabel(payment.billingPeriod))}
${row("Payment method", payment.paymentMethod)}
${row("M-Pesa / reference", payment.mpesaCode)}
${rentAmount > 0 ? row("Rent portion", formatKES(rentAmount)) : ""}
${depositAmount > 0 ? row("Security deposit portion", formatKES(depositAmount)) : ""}
${waterAmount > 0 ? row("Water portion", formatKES(waterAmount)) : ""}
${powerAmount > 0 ? row("Power portion", formatKES(powerAmount)) : ""}
${row("Verification code", payment.verificationCode)}
${row("Final approval", [payment.stage3By, payment.stage3At].filter(Boolean).join(" · "))}
</table>
${stampLine ? `<p style="font-size:11px;color:#64748b;margin-top:14px">Approval trail: ${escapeHtml(stampLine)}</p>` : ""}
${signatureHtml ? `<div style="margin-top:16px">${signatureHtml}<p style="font-size:11px;color:#64748b;margin:4px 0 0">Signed: ${escapeHtml(signerName)}</p></div>` : ""}
<span class="stamp">FINAL APPROVED · STAMPED</span>
<p class="foot">This receipt was downloaded from your tenant portal. Verify it with the agency using the verification code above.<br/>Powered by Ambua Nest Realty</p>
<p class="no-print" style="margin-top:16px"><button onclick="window.print()">Print / Save as PDF</button></p>
</main></body></html>`;

    const url = new URL(request.url);
    const download = url.searchParams.get("download") === "1";
    const filename = `receipt-${(payment.mpesaCode || payment.id).replace(/[^A-Za-z0-9_-]/g, "")}.html`;

    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
        ...(download
          ? { "Content-Disposition": `attachment; filename="${filename}"` }
          : {}),
      },
    });
  });
}
