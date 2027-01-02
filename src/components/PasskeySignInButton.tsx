"use client";

import React, { useState, useSyncExternalStore } from "react";
import {
  startAuthentication,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { AlertCircle, Fingerprint, Loader2 } from "lucide-react";

function subscribeNoop() {
  return () => undefined;
}
function passkeySupportedSnapshot() {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function";
}
function passkeySupportedServerSnapshot() {
  return false;
}

interface PasskeySignInButtonProps {
  /** Role-specific sign-in surfaces constrain which passkeys may be used. */
  scope?: "admin" | "scout_only";
  /** Optional custom redirect handler (e.g. /scout keeps ?shared=… params). */
  onSuccess?: (redirect: string) => void;
  className?: string;
}

/**
 * "Sign in with Fingerprint / Face Scan" — a platform-authenticator passkey
 * option alongside (never replacing) password, access-code and WhatsApp OTP.
 * Rendered only when `window.PublicKeyCredential` is available.
 */
export function PasskeySignInButton({
  scope,
  onSuccess,
  className = "",
}: PasskeySignInButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supported = useSyncExternalStore(
    subscribeNoop,
    passkeySupportedSnapshot,
    passkeySupportedServerSnapshot
  );

  if (!supported) return null;

  const signIn = async () => {
    setError(null);
    setBusy(true);
    try {
      const optionsRes = await fetch("/api/auth/passkey/login/options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope }),
        cache: "no-store",
      });
      const optionsJson = (await optionsRes.json().catch(() => ({}))) as {
        optionsJSON?: PublicKeyCredentialRequestOptionsJSON;
        error?: string;
      };
      if (!optionsRes.ok || !optionsJson.optionsJSON) {
        throw new Error(optionsJson.error || "Passkey sign-in is not available right now.");
      }

      let response: AuthenticationResponseJSON;
      try {
        response = await startAuthentication({ optionsJSON: optionsJson.optionsJSON });
      } catch {
        // Browser/authenticator cancellation is a normal user action, not a
        // server error; never surface raw WebAuthn exception details.
        throw new Error("Fingerprint / Face Scan was cancelled or not recognised.");
      }

      const verifyRes = await fetch("/api/auth/passkey/login/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ response, scope }),
        cache: "no-store",
      });
      const verifyJson = (await verifyRes.json().catch(() => ({}))) as {
        ok?: boolean;
        redirect?: string;
        error?: string;
      };
      if (!verifyRes.ok || !verifyJson.ok) {
        throw new Error(verifyJson.error || "Passkey sign-in could not be completed.");
      }

      const redirect = verifyJson.redirect || (scope === "scout_only" ? "/scout" : "/dashboard");
      if (onSuccess) {
        onSuccess(redirect);
        setBusy(false);
      } else {
        window.location.assign(redirect);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passkey sign-in could not be completed.");
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => void signIn()}
        disabled={busy}
        className={`flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm font-bold text-forest transition hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-60 ${className}`}
      >
        {busy ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Fingerprint className="h-4 w-4" />
        )}
        {busy ? "Checking your device…" : "Sign in with Fingerprint / Face Scan"}
      </button>
      {error ? (
        <p
          role="alert"
          className="flex items-start gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] font-semibold text-rose-700"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}

export default PasskeySignInButton;
