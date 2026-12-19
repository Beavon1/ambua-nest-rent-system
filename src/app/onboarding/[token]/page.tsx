import type { Metadata } from "next";
import Link from "next/link";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agencyInvites } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { OnboardingForm } from "@/components/OnboardingForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your Ambua Nest trial invite",
  robots: { index: false, follow: false },
};

interface InvitePreview {
  invitedAgencyName: string;
  invitedPhone: string;
  invitedEmail: string;
  trialDays: number;
}

async function loadInvite(
  token: string
): Promise<{ invite: InvitePreview | null; error: string | null }> {
  return withDatabaseReady(async () => {
    const [row] = await db
      .select()
      .from(agencyInvites)
      .where(eq(agencyInvites.inviteToken, token))
      .limit(1);

    if (!row) {
      return {
        invite: null,
        error: "This invite link is not recognised. Ask Ambua Nest Realty for a new one.",
      };
    }
    if (row.revokedAt) {
      return { invite: null, error: "This invite link has been revoked." };
    }
    if (row.usedByAgencyId) {
      return {
        invite: null,
        error: "This invite has already been used. Sign in to your workspace instead.",
      };
    }
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
      return {
        invite: null,
        error: "This invite link has expired. Ask Ambua Nest Realty for a new one.",
      };
    }

    return {
      invite: {
        invitedAgencyName: row.invitedAgencyName,
        invitedPhone: row.invitedPhone,
        invitedEmail: row.invitedEmail,
        trialDays: row.trialDays,
      },
      error: null,
    };
  });
}

export default async function InvitedOnboardingPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const { invite, error } = await loadInvite(token).catch(() => ({
    invite: null,
    error: "We could not check that invite right now. Please try again shortly.",
  }));

  return (
    <main className="min-h-screen bg-slate-50 px-3 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto mb-4 flex w-full max-w-5xl items-center justify-between">
        <Link href="/" className="text-xs font-extrabold text-[#064E3B]">
          ← Ambua Nest Realty
        </Link>
        <p className="text-[11px] text-slate-500">Invitation · single use</p>
      </div>

      {error ? (
        <div className="mx-auto max-w-lg rounded-3xl border border-rose-200 bg-white p-6 text-center shadow-xl">
          <p className="text-sm font-extrabold text-rose-700">Invite unavailable</p>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-600">{error}</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Link
              href="/onboarding"
              className="rounded-xl bg-[#064E3B] px-3 py-2 text-xs font-bold text-white"
            >
              Start a trial anyway
            </Link>
            <Link
              href="/agency-login"
              className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700"
            >
              Sign in
            </Link>
          </div>
        </div>
      ) : (
        <OnboardingForm inviteToken={token} invite={invite} />
      )}

      <p className="mx-auto mt-6 max-w-5xl text-center text-[10px] text-slate-400">
        Ambua Nest Realty · Reg BN-P7SEBWY7 · KRA PIN A017460595Z · BRS validation by SMS
        to 21546. Your 30-day trial starts after this form is submitted.
      </p>
    </main>
  );
}
