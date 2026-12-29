/**
 * Firebase service-account configuration loader (server-only).
 *
 * Required environment variables:
 *   FIREBASE_PROJECT_ID     — e.g. "ambua-nest-realty"
 *   FIREBASE_CLIENT_EMAIL   — the service-account email (…@…iam.gserviceaccount.com)
 *   FIREBASE_PRIVATE_KEY    — the multiline PEM private key. "\n" escapes in
 *                             single-line env vars are converted to real newlines.
 *
 * VAPID web-push (the older scout/agent channel) is separate and untouched.
 */
export interface FirebaseServiceConfig {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  configured: boolean;
  missing: string[];
}

function readEnv(env: Partial<Record<string, string>>): { projectId: string; clientEmail: string; privateKey: string } {
  return {
    projectId: (env.FIREBASE_PROJECT_ID ?? "").trim(),
    clientEmail: (env.FIREBASE_CLIENT_EMAIL ?? "").trim(),
    privateKey: (env.FIREBASE_PRIVATE_KEY ?? "").trim().replace(/\\n/g, "\n"),
  };
}

export function firebaseConfig(env: Partial<Record<string, string>> = process.env): FirebaseServiceConfig {
  const { projectId, clientEmail, privateKey } = readEnv(env);
  const missing: string[] = [];
  if (!projectId) missing.push("FIREBASE_PROJECT_ID");
  if (!clientEmail) missing.push("FIREBASE_CLIENT_EMAIL");
  if (!privateKey) missing.push("FIREBASE_PRIVATE_KEY");
  return {
    projectId,
    clientEmail,
    privateKey,
    configured: missing.length === 0,
    missing,
  };
}

/**
 * Guardrail shared by every outbound notification copy builder: the text may
 * never carry M-Pesa Till numbers, Beavon Atambo payment credentials or
 * viewing-fee collection instructions. Notifications link to the site; the
 * listing page carries its own approved payment/booking copy.
 */
const FORBIDDEN_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /9597373/, label: "M-Pesa Till number" },
  { re: /till\s*(?:no|number)?\s*[:=]?\s*9597373/i, label: "M-Pesa Till reference" },
  { re: /pay\s*(?:via|to)\s*(?:mpesa|m-?pesa)/i, label: "M-Pesa payment instruction" },
  { re: /viewing\s*fee/i, label: "Viewing-fee mention" },
  { re: /beavon\s*(?:atambo)?\s*(?:payment|paybill|account)/i, label: "Personal payment credential" },
];

export function notificationCopyViolations(text: string): string[] {
  return FORBIDDEN_PATTERNS.filter((pattern) => pattern.re.test(text)).map((pattern) => pattern.label);
}

/** Strips any guardrail-violating segment from generated copy (defence in depth). */
export function sanitizeNotificationCopy(text: string): string {
  let value = text;
  for (const pattern of FORBIDDEN_PATTERNS) {
    value = value.replace(pattern.re, "");
  }
  return value.replace(/\s{2,}/g, " ").trim();
}
