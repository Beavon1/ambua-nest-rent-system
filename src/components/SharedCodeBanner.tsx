import { UserRound } from "lucide-react";

/** Shown to staff who used the agency's shared code instead of their own login. */
export function SharedCodeBanner({ ownerView }: { ownerView: boolean }) {
  return (
    <p className="no-print flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-950">
      <UserRound className="h-4 w-4 shrink-0 text-amber-700" aria-hidden />
      <span className="min-w-0 flex-1 basis-56">
        You are signed in with a shared code, so receipts and the audit trail say
        &ldquo;Agency Admin&rdquo; instead of your name.
      </span>
      <a
        href={ownerView ? "/settings/team" : "/agency-login"}
        className="inline-flex min-h-11 items-center font-bold text-amber-900 underline underline-offset-2"
      >
        {ownerView ? "Create named logins" : "Sign in with your name"}
      </a>
    </p>
  );
}
