import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, Home } from "lucide-react";
import { SignupForm } from "@/components/SignupForm";
import { PLANS, TRIAL_DAYS } from "@/lib/plans";

/**
 * Self-serve trial signup.
 *
 * Indexable (it is one of the two public marketing routes) and deliberately
 * free of any session read, so a signed-in owner can still open it to create a
 * second workspace without being bounced.
 */
export const revalidate = 3600;

const TITLE = "Start your 30-day free trial";
const DESCRIPTION =
  "Create your agency workspace in a minute: Agency Name, Admin Name, Email, Phone, Password. Full access for 30 days — M-Pesa reconciliation, commission statements, portals and stamped receipts. No card required.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/signup" },
  openGraph: {
    type: "website",
    siteName: "Ambua Nest Realty",
    title: TITLE,
    description: DESCRIPTION,
    url: "/signup",
    locale: "en_KE",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true },
  },
};

export default function SignupPage() {
  return (
    <div className="min-h-screen bg-canvas">
      <header className="border-b border-hairline bg-canvas/90">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link href="/" className="flex items-center gap-2.5" aria-label="Ambua Nest Realty home">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-forest text-white">
              <Home className="h-4 w-4" aria-hidden />
            </span>
            <span className="text-[13px] font-black tracking-tight text-forest">Ambua Nest Realty</span>
          </Link>
          <Link
            href="/login"
            className="rounded-xl border border-hairline-strong bg-white px-3 py-2 text-[11.5px] font-bold text-slate-700 transition hover:bg-group"
          >
            Agency Sign In
          </Link>
        </div>
      </header>

      <main className="mx-auto grid max-w-5xl gap-6 px-4 py-8 sm:px-6 lg:grid-cols-[1.05fr_0.95fr] lg:items-start">
        <SignupForm />

        <aside className="space-y-3">
          <section className="rounded-2xl border border-hairline bg-white p-4 shadow-card">
            <h2 className="text-[13px] font-extrabold text-slate-900">What happens when you sign up</h2>
            <ol className="mt-2 space-y-2 text-[11.5px] leading-relaxed text-slate-600">
              {[
                `A brand-new agency ID is provisioned with plan = trial and trial_ends_at = now + ${TRIAL_DAYS} days.`,
                "You are signed straight into your own empty workspace — no Ambua Nest Realty plots, tenants or super-admin access is visible.",
                "Add your first plot and units, or import a spreadsheet, and start logging rent from the M-Pesa SMS you already receive.",
                "When the trial ends, reads and exports keep working; only new writes pause until a plan is activated.",
              ].map((item) => (
                <li key={item} className="flex gap-1.5">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-collected" aria-hidden />
                  <span>{item}</span>
                </li>
              ))}
            </ol>
          </section>

          <section className="rounded-2xl border border-hairline bg-white p-4 shadow-card">
            <h2 className="text-[13px] font-extrabold text-slate-900">Plans after the trial</h2>
            <ul className="mt-2 divide-y divide-hairline">
              {PLANS.map((plan) => (
                <li key={plan.tier} className="flex items-baseline justify-between gap-2 py-1.5 text-[11.5px]">
                  <span className="font-bold text-slate-800">
                    {plan.name} <span className="font-medium text-slate-500">· {plan.units}</span>
                  </span>
                  <span className="font-mono text-[11px] font-black text-forest">{plan.priceLabel}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[10.5px] leading-relaxed text-slate-500">
              Prices are per agency workspace per month, activated by Ambua Nest Realty (+254 722 712
              935). No card details are collected in the app.
            </p>
          </section>

          <section className="rounded-2xl border border-gold/25 bg-gold-soft p-4">
            <h2 className="text-[12.5px] font-extrabold text-gold">Prefer a walkthrough?</h2>
            <p className="mt-1 text-[11.5px] leading-relaxed text-slate-700">
              Call or WhatsApp{" "}
              <a href="tel:+254722712935" className="font-bold text-forest hover:underline">
                +254 722 712 935
              </a>{" "}
              and we will set the workspace up with you.
            </p>
          </section>
        </aside>
      </main>

      <footer className="border-t border-hairline px-4 py-4 text-center text-[10px] text-slate-500 sm:px-6">
        Ambua Nest Realty · Reg BN-P7SEBWY7 · KRA PIN A017460595Z · Rent Paybill 522533 · BRS
        validation by SMS to 21546
      </footer>
    </div>
  );
}
