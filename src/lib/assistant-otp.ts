import crypto from "crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "@/db";
import { assistantOtpChallenges } from "@/db/schema";
import { normalizeKenyanPhone } from "./phone";
import { resolveFinancialIdentity } from "./assistant-financial-tools";
import { sendWhatsAppTemplate, sendWhatsAppText } from "./whatsapp-send";

export const ASSISTANT_OTP_COOKIE = "ambua_assistant_otp";
const OTP_TTL_MS = 10 * 60 * 1000;
const VERIFIED_TTL_MS = 30 * 60 * 1000;
const MAX_ATTEMPTS = 5;

function codeHash(challengeId: string, code: string): string {
  const pepper = process.env.SESSION_SECRET || process.env.GEMINI_API_KEY || "ambua-assistant-otp";
  return crypto.createHmac("sha256", pepper).update(`${challengeId}:${code}`).digest("hex");
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "hex");
  const b = Buffer.from(right, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function issueAssistantOtp(rawPhone: string): Promise<{
  challengeId: string;
  delivery: string;
  error: string;
}> {
  const phone = normalizeKenyanPhone(rawPhone);
  if (!phone) throw new Error("Enter a valid Kenyan mobile number, e.g. 07… or 2547…");
  const identity = await resolveFinancialIdentity({ verifiedPhone: phone });
  if (!identity.verified || !identity.agencyId) {
    // Same public wording for unknown and ambiguous numbers: do not enumerate accounts.
    throw new Error("We couldn't securely verify that number here. Please use your portal link or contact your agency desk.");
  }

  const recent = await db
    .select({ id: assistantOtpChallenges.id })
    .from(assistantOtpChallenges)
    .where(and(eq(assistantOtpChallenges.phone, phone), gt(assistantOtpChallenges.createdAt, new Date(Date.now() - 15 * 60 * 1000))));
  if (recent.length >= 3) throw new Error("Too many codes requested. Please wait 15 minutes and try again.");

  const challengeId = `aotp-${crypto.randomUUID()}`;
  const code = String(crypto.randomInt(0, 10_000)).padStart(4, "0");
  await db.insert(assistantOtpChallenges).values({
    id: challengeId,
    phone,
    codeHash: codeHash(challengeId, code),
    expiresAt: new Date(Date.now() + OTP_TTL_MS),
  });

  const templateName = process.env.WHATSAPP_TEMPLATE_ASSISTANT_OTP?.trim() || "";
  if (templateName) {
    const sent = await sendWhatsAppTemplate({
      agencyId: identity.agencyId,
      to: phone,
      templateName,
      languageCode: "en",
      bodyParameters: [code],
      copyCodeButton: process.env.WHATSAPP_ASSISTANT_OTP_COPY_CODE_BUTTON === "false" ? undefined : { code },
      bodyPreview: "[Financial assistant verification code — redacted]",
      relatedType: "notice",
      relatedId: challengeId,
    });
    return { challengeId, delivery: sent.status, error: sent.error };
  }

  const sent = await sendWhatsAppText({
    agencyId: identity.agencyId,
    to: phone,
    body: `Your secure property desk code is ${code}. It expires in 10 minutes. Usishare na mtu.`,
    logBodyPreview: "[Financial assistant verification code — redacted]",
    relatedType: "notice",
    relatedId: challengeId,
  });
  return { challengeId, delivery: sent.status, error: sent.error };
}

export async function verifyAssistantOtp(challengeId: string, code: string): Promise<{ ok: boolean; phone: string; error: string }> {
  if (!/^\d{4}$/.test(code)) return { ok: false, phone: "", error: "Enter the 4-digit code sent to WhatsApp." };
  const [row] = await db.select().from(assistantOtpChallenges).where(eq(assistantOtpChallenges.id, challengeId)).limit(1);
  if (!row || row.consumedAt || row.expiresAt.getTime() <= Date.now()) return { ok: false, phone: "", error: "That code has expired. Please request a new one." };
  if (row.attempts >= MAX_ATTEMPTS) return { ok: false, phone: "", error: "Too many incorrect attempts. Please request a new code." };
  const valid = safeEqual(row.codeHash, codeHash(challengeId, code));
  if (!valid) {
    await db.update(assistantOtpChallenges).set({ attempts: sql`${assistantOtpChallenges.attempts} + 1` }).where(eq(assistantOtpChallenges.id, challengeId));
    return { ok: false, phone: "", error: "That code is not correct. Please check WhatsApp and try again." };
  }
  await db.update(assistantOtpChallenges).set({
    verifiedAt: new Date(),
    expiresAt: new Date(Date.now() + VERIFIED_TTL_MS),
    attempts: sql`${assistantOtpChallenges.attempts} + 1`,
  }).where(eq(assistantOtpChallenges.id, challengeId));
  return { ok: true, phone: row.phone, error: "" };
}

export async function readVerifiedAssistantPhone(challengeId: string): Promise<string> {
  if (!challengeId) return "";
  const [row] = await db.select().from(assistantOtpChallenges).where(eq(assistantOtpChallenges.id, challengeId)).limit(1);
  if (!row?.verifiedAt || row.consumedAt || row.expiresAt.getTime() <= Date.now()) return "";
  if (row.verifiedAt.getTime() + VERIFIED_TTL_MS <= Date.now()) return "";
  return row.phone;
}
