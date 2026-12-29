import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { loadPortalContext, portalPathForRole } from "@/lib/portal-server";
import {
  ArrowRight,
  BadgeCheck,
  Banknote,
  Building2,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Compass,
  FileText,
  Landmark,
  MessageCircle,
  Printer,
  Receipt,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Users,
  Wallet,
} from "lucide-react";
import { CAPABILITY_STRIP, PLANS, PLATFORM_TRIAL_NOTE, TRIAL_DAYS, TRIAL_HEADLINE } from "@/lib/plans";
import { FounderProfileSection } from "@/components/FounderProfileSection";
import { loadFounderProfile } from "@/lib/founder-profile";

/**
 * Public marketing entry point.
 *
 * Server-rendered public marketing entry. Signed-out visitors see the landing
 * page; signed-in visitors are sent to the portal selected from their session.
 */
export const dynamic = "force-dynamic";

const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://ambua-nest-rent-system.onrender.com").replace(/\/+$/, "");

const TITLE = "Ambua Nest Realty — Rent & M-Pesa Management Software for Kenyan Agencies";
const DESCRIPTION =
  "Ambua Nest Realty is rent management software for Kenyan property agencies: M-Pesa rent reconciliation, commission landlord statements, caretaker, landlord and tenant portals, and A4 or 80mm stamped receipts. Start a 30-day free trial — no card required.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  keywords: [
    "rent management software Kenya",
    "M-Pesa rent reconciliation",
    "landlord statement software",
    "property management Eldoret",
    "caretaker portal Kenya",
    "rent receipt A4 80mm",
    "agency commission",
  ],
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    siteName: "Ambua Nest Realty",
    title: TITLE,
    description: DESCRIPTION,
    url: "/",
    locale: "en_KE",
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true },
  },
};

const FEATURES = [
  {
    icon: Smartphone,
    title: "M-Pesa rent reconciliation",
    body: "Paste a Paybill SMS or let the webhook land it: codes are normalised, duplicates blocked, overpayments flagged as credit and split payments matched to the right unit.",
  },
  {
    icon: Banknote,
    title: "Commission statements",
    body: "Commission, arrears and deductions computed per plot, settled on each plot's payout day, with PENDING / PAID / OVERDUE on every landlord statement.",
  },
  {
    icon: Users,
    title: "Caretaker, landlord & tenant portals",
    body: "Scoped links — no passwords to share. Caretakers log field payments, landlords approve payouts, tenants pull their own receipts. Nobody sees another plot&rsquo;s ledger.",
  },
  {
    icon: Printer,
    title: "A4 and 80mm documents",
    body: "Stamped A4 receipts are the default; 80mm thermal is one tap away. Verification codes, stage watermarks and an approval trail are printed on every copy.",
  },
  {
    icon: ClipboardCheck,
    title: "Move-in / move-out checklists",
    body: "Meter readings, keys, itemised deductions and the refundable deposit settlement — kept separate from rent credit so the numbers never blur.",
  },
  {
    icon: ShieldCheck,
    title: "Audit trail & data ownership",
    body: "Every edit, waiver, void, tick and payout is written to an immutable audit log, and a one-click export pack means the data is always yours.",
  },
] as const;

const STEPS = [
  {
    step: "01",
    title: "Create your agency workspace",
    body: "Agency name, your name, phone, email and a password. Takes a minute, opens on an empty workspace of your own, and starts the 30-day clock.",
  },
  {
    step: "02",
    title: "Add plots, units and tenants",
    body: "Add a plot, its rooms and the tenants in them — or import what you already keep in a spreadsheet. Rent, water and deposit balances stay independent.",
  },
  {
    step: "03",
    title: "Collect, stamp and settle",
    body: "Log or reconcile rent, print or WhatsApp the stamped receipt, review the 3-stage approval, then pay the landlord on the plot's payout day.",
  },
] as const;

const FAQS = [
  {
    q: "How does the 30-day free trial work?",
    a: "Every new agency workspace gets 30 days of full access, with no card details collected. When the trial ends, the workspace becomes read-only: you can still open every record and export CSV or print documents, but new payments, tenants and notices pause until a plan is activated.",
  },
  {
    q: "Do I need a Paybill to start?",
    a: "No. You can log payments from the M-Pesa confirmation SMS you already receive, and add your Paybill business number later so automatic reconciliation and receipts use it.",
  },
  {
    q: "How is the management commission calculated?",
    a: "Commission is a percentage of rent collected or a flat fee, set per agency and per plot, with arrears and agreed deductions shown separately. The net payout is due on the payout day you set for each plot, and every amount is visible on the landlord statement.",
  },
  {
    q: "Can tenants and caretakers use it without email?",
    a: "Yes. Caretaker, landlord and tenant access uses revocable scoped links sent over WhatsApp, so there is no email or app install. A receipt also carries a verification code a tenant can check on the public verification page.",
  },
  {
    q: "Where is my data stored?",
    a: "In a PostgreSQL database bound to your agency ID. Workspaces are isolated from each other, and Ambua Nest Realty staff cannot see another agency&rsquo;s plots or tenants inside your workspace.",
  },
] as const;

/** Full Ambua Nest Realty lockup (emblem + "Ambua Nest Realty" wordmark). */
const logo = (
  // eslint-disable-next-line @next/next/no-img-element
  <img
    src="/brand/ambua-nest-realty-logo.png"
    alt="Ambua Nest Realty"
    className="h-20 w-auto sm:h-24"
  />
);

/** Emblem-only mark for compact brand rows (footer). */
const emblem = (
  // eslint-disable-next-line @next/next/no-img-element
  <img
    src="/brand/ambua-nest-realty-emblem.png"
    alt=""
    className="h-11 w-auto"
  />
);

export default async function LandingPage() {
  // The public landing page remains available to signed-out visitors. In an
  // installed TWA (and on the web), authenticated users enter their own
  // session-derived portal; authorization remains enforced by each destination.
  const context = await loadPortalContext().catch(() => null);
  if (context) redirect(portalPathForRole(context.session.role));

  // Public founder & agency profile (migration 0033) — also used for JSON-LD.
  const founder = await loadFounderProfile();

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Ambua Nest Realty Rent Management System",
    applicationCategory: "BusinessApplication",
    applicationSubCategory: "Property management",
    operatingSystem: "Web browser",
    url: `${SITE_URL}/`,
    description: DESCRIPTION,
    inLanguage: "en-KE",
    featureList: CAPABILITY_STRIP,
    founder: {
      "@type": "Person",
      name: founder.founderName,
      jobTitle: founder.founderTitle,
      description: founder.founderBio,
      ...(founder.founderPhotoUrl ? { image: founder.founderPhotoUrl } : {}),
    },
    publisher: {
      "@type": "Organization",
      name: "Ambua Nest Realty",
      url: `${SITE_URL}/`,
      telephone: "+254722712935",
      email: "eldorethousefinder.helpdesk@gmail.com",
      address: {
        "@type": "PostalAddress",
        streetAddress: "Floor 001, Room 001, Langas Road",
        addressLocality: "Eldoret",
        addressRegion: "Uasin Gishu County",
        addressCountry: "KE",
      },
      identifier: [
        { "@type": "PropertyValue", name: "Business registration", value: "BN-P7SEBWY7" },
        { "@type": "PropertyValue", name: "KRA PIN", value: "A017460595Z" },
      ],
    },
    offers: PLANS.map((plan) => ({
      "@type": "Offer",
      name: plan.name,
      price: plan.priceLabel.replace(/[^\d]/g, ""),
      priceCurrency: "KES",
      description: `${plan.units} · ${plan.blurb}`,
      url: `${SITE_URL}/signup`,
      availability: "https://schema.org/InStock",
    })),
  };

  return (
    <div className="min-h-screen bg-canvas text-slate-900">
      <script
        type="application/ld+json"
        // Structured data: SoftwareApplication + publisher Organization + offers.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      {/* ------------------------------------------------------------ header --- */}
      <header className="sticky top-0 z-40 border-b border-hairline bg-canvas/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link href="/" className="flex items-center" aria-label="Ambua Nest Realty home">
            {logo}
          </Link>

          <nav aria-label="Sections" className="order-3 flex w-full items-center gap-4 text-[11.5px] font-bold text-slate-600 sm:order-none sm:w-auto sm:text-xs">
            <a href="#features" className="hover:text-forest">Features</a>
            <a href="#how" className="hover:text-forest">How it works</a>
            <a href="#pricing" className="hover:text-forest">Pricing</a>
            <a href="#faq" className="hover:text-forest">FAQ</a>
          </nav>

          <div className="flex items-center gap-2">
            <Link
              href="/login"
              className="rounded-xl border border-hairline-strong bg-white px-3 py-2 text-[11.5px] font-bold text-slate-700 transition hover:bg-group sm:text-xs"
            >
              Agency Sign In
            </Link>
            <Link
              href="/signup"
              className="inline-flex items-center gap-1.5 rounded-xl bg-forest px-3 py-2 text-[11.5px] font-bold text-white shadow-sm transition hover:bg-accent sm:text-xs"
            >
              Start {TRIAL_DAYS}-Day Free Trial
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* -------------------------------------------------------------- hero --- */}
        <section className="relative overflow-hidden">
          <div
            aria-hidden
            className="pointer-events-none absolute -top-40 -right-32 h-[28rem] w-[28rem] rounded-full bg-accent-soft blur-3xl"
          />
          <div className="relative mx-auto grid max-w-6xl gap-8 px-4 pt-10 pb-12 sm:px-6 lg:grid-cols-[1.05fr_0.95fr] lg:items-center lg:pt-16">
            <div>
              <p className="inline-flex items-center gap-1.5 rounded-full bg-gold-soft px-2.5 py-1 text-[10.5px] font-black uppercase tracking-[0.12em] text-gold ring-1 ring-gold/20">
                <Sparkles className="h-3 w-3" aria-hidden /> {TRIAL_HEADLINE}
              </p>
              <h1 className="mt-3 text-[30px] leading-[1.1] font-black tracking-tight text-forest sm:text-[42px]">
                Rent collection, commission and stamped receipts —{" "}
                <span className="text-accent">in one ledger.</span>
              </h1>
              <p className="mt-3 max-w-xl text-[13.5px] leading-relaxed text-slate-600 sm:text-[15px]">
                Ambua Nest Realty runs Kenyan rental portfolios: M-Pesa rent matched to the right
                unit, caretakers logging field payments, landlords approving payouts, and every
                tenant leaving with an A4 receipt that carries a verification code.
              </p>

              <div className="mt-5 flex flex-wrap items-center gap-2.5">
                <Link
                  href="/signup"
                  className="inline-flex items-center gap-2 rounded-xl bg-forest px-4 py-3 text-[13px] font-black text-white shadow-md transition hover:bg-accent"
                >
                  Start {TRIAL_DAYS}-Day Free Trial
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
                <Link
                  href="/login"
                  className="inline-flex items-center gap-2 rounded-xl border border-hairline-strong bg-white px-4 py-3 text-[13px] font-bold text-slate-700 transition hover:bg-group"
                >
                  <Building2 className="h-4 w-4 text-accent" aria-hidden />
                  Agency Sign In
                </Link>
              </div>

              <p className="mt-2.5 text-[11px] font-semibold text-slate-500">
                No card required · full access for {TRIAL_DAYS} days · your records stay exportable
                afterwards
              </p>

              <ul className="mt-5 grid gap-1.5 text-[11.5px] font-semibold text-slate-600 sm:grid-cols-2">
                {CAPABILITY_STRIP.map((item) => (
                  <li key={item} className="flex items-center gap-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-collected" aria-hidden />
                    {item}
                  </li>
                ))}
              </ul>
            </div>

            {/* Product preview — pure markup, no image payload. */}
            <div className="relative">
              <div
                aria-hidden
                className="absolute -inset-3 rounded-[2rem] bg-gradient-to-br from-forest/10 via-transparent to-gold/10"
              />
              <div className="relative rounded-2xl border border-hairline bg-white p-4 shadow-xl">
                <div className="flex items-center justify-between border-b border-hairline pb-2">
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-[0.14em] text-accent">
                      Ambua Nest Realty
                    </p>
                    <p className="text-[9.5px] text-slate-500">Official rent receipt · A4</p>
                  </div>
                  <span className="rounded-full border border-forest/30 px-2 py-0.5 text-[8.5px] font-black uppercase tracking-widest text-forest">
                    Final approved
                  </span>
                </div>

                <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
                  {[
                    ["Tenant", "Grace Wanjiku"],
                    ["Unit", "B-04 · Benom Kokwas"],
                    ["Channel", "M-Pesa Paybill"],
                    ["Code", "TD42K9M1PQ"],
                    ["Rent period", "Dec 2026"],
                    ["Amount", "KES 8,500"],
                    ["Paid at", "11 Dec, 09:04 EAT"],
                    ["Entered", "11 Dec, 09:06 EAT"],
                  ].map(([key, value]) => (
                    <div key={key} className="flex justify-between gap-1 border-b border-dotted border-hairline pb-0.5">
                      <dt className="text-slate-500">{key}</dt>
                      <dd className="font-bold text-slate-800">{value}</dd>
                    </div>
                  ))}
                </dl>

                <div className="mt-2 grid grid-cols-3 gap-1.5 text-center">
                  {[
                    ["Expected", "KES 8,500"],
                    ["Paid", "KES 8,500"],
                    ["Arrears", "KES 0"],
                  ].map(([key, value]) => (
                    <div key={key} className="rounded-lg border border-hairline px-1 py-1">
                      <p className="text-[7.5px] font-bold uppercase tracking-wide text-slate-500">{key}</p>
                      <p className="font-mono text-[10px] font-black text-slate-900">{value}</p>
                    </div>
                  ))}
                </div>

                <div className="mt-2 flex items-center justify-between rounded-lg bg-accent-soft px-2 py-1.5">
                  <p className="text-[9px] font-bold text-forest">
                    Verification code <span className="font-mono">ANR-301C560</span>
                  </p>
                  <BadgeCheck className="h-3.5 w-3.5 text-collected" aria-hidden />
                </div>

                <div className="mt-2 flex items-center justify-between rounded-lg border border-hairline px-2 py-1.5">
                  <p className="text-[9px] font-bold text-slate-600">Commission · 5% · net payout 15 Jan</p>
                  <span className="rounded-full bg-collected-soft px-1.5 py-0.5 text-[8px] font-black text-collected">
                    PAID
                  </span>
                </div>
              </div>

              <div className="relative mt-2 grid grid-cols-2 gap-2 text-[10px] font-bold">
                <div className="flex items-center gap-1.5 rounded-xl border border-hairline bg-white px-2.5 py-2 text-slate-600">
                  <MessageCircle className="h-3.5 w-3.5 text-collected" aria-hidden />
                  WhatsApp receipt sent
                </div>
                <div className="flex items-center gap-1.5 rounded-xl border border-hairline bg-white px-2.5 py-2 text-slate-600">
                  <CalendarClock className="h-3.5 w-3.5 text-gold" aria-hidden />
                  Quiet hours respected
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ------------------------------------------- portal entry cards ---
             Quick sign-in cards for the two public portals. The Scout &
             Field Agent Portal card sits directly below the Rent Management
             Portal card, per the public landing layout. */}
        <section aria-label="Portal sign-in" className="border-t border-hairline bg-white/70">
          <div className="mx-auto grid max-w-6xl gap-3 px-4 py-8 sm:px-6 md:grid-cols-2">
            <article className="flex flex-col rounded-2xl border border-hairline bg-white p-4 shadow-card">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-accent-soft text-forest">
                <Building2 className="h-4.5 w-4.5" aria-hidden />
              </span>
              <h2 className="mt-2.5 text-[14px] font-extrabold text-slate-900">Rent Management Portal</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
                Agency, landlord, caretaker &amp; tenant sign-in — rent, M-Pesa reconciliation, receipts and approvals.
              </p>
              <div className="mt-3">
                <Link
                  href="/login"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-forest px-3.5 py-2.5 text-[12px] font-black text-white shadow-sm transition hover:bg-accent"
                >
                  Portal sign in <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
              </div>
            </article>

            <article className="flex flex-col rounded-2xl border border-hairline bg-white p-4 shadow-card">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-gold-soft text-gold">
                <Compass className="h-4.5 w-4.5" aria-hidden />
              </span>
              <h2 className="mt-2.5 text-[14px] font-extrabold text-slate-900">Scout &amp; Field Agent Portal</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
                Scout sign-in, listings &amp; house requests.
              </p>
              <div className="mt-3">
                <Link
                  href="/scout/login"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-forest px-3.5 py-2.5 text-[12px] font-black text-white shadow-sm transition hover:bg-accent"
                >
                  Scout sign in <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                </Link>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] font-semibold text-slate-500">
                  <Link href="/scout/register" className="underline underline-offset-2 transition hover:text-forest">Become a scout</Link>
                  <span aria-hidden>·</span>
                  <Link href="/scout/set-password" className="underline underline-offset-2 transition hover:text-forest">Set / reset password</Link>
                </div>
              </div>
            </article>
          </div>
        </section>

        {/* --------------------------------------------------------- features --- */}
        <section id="features" className="border-y border-hairline bg-white/70">
          <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
            <p className="text-[10.5px] font-black uppercase tracking-[0.16em] text-accent">
              Built for the Kenyan rent cycle
            </p>
            <h2 className="mt-1.5 max-w-2xl text-[24px] font-black tracking-tight text-forest sm:text-[30px]">
              Everything an agency does between the 1st and payout day
            </h2>
            <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-slate-600">
              Rent arrives by M-Pesa, rarely with a tidy reference. Ambua Nest turns those
              confirmations into a per-unit ledger, stamps the paperwork, and settles the landlord
              without a single spreadsheet.
            </p>

            <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((feature) => {
                const Icon = feature.icon;
                return (
                  <article
                    key={feature.title}
                    className="rounded-2xl border border-hairline bg-white p-4 shadow-card transition hover:-translate-y-0.5 hover:shadow-md"
                  >
                    <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-accent-soft text-forest">
                      <Icon className="h-4.5 w-4.5" aria-hidden />
                    </span>
                    <h3 className="mt-2.5 text-[13.5px] font-extrabold text-slate-900">{feature.title}</h3>
                    <p
                      className="mt-1 text-[12px] leading-relaxed text-slate-600"
                      dangerouslySetInnerHTML={{ __html: feature.body }}
                    />
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        {/* --------------------------------------------------------- how it works --- */}
        <section id="how" className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-[10.5px] font-black uppercase tracking-[0.16em] text-accent">
                From signup to the first stamped receipt
              </p>
              <h2 className="mt-1.5 text-[24px] font-black tracking-tight text-forest sm:text-[30px]">
                Three steps, about ten minutes
              </h2>
            </div>
            <Link
              href="/signup"
              className="inline-flex items-center gap-1.5 rounded-xl border border-hairline-strong bg-white px-3 py-2 text-[12px] font-bold text-slate-700 transition hover:bg-group"
            >
              Create my workspace <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>

          <ol className="mt-6 grid gap-3 sm:grid-cols-3">
            {STEPS.map((item) => (
              <li key={item.step} className="relative rounded-2xl border border-hairline bg-white p-4 shadow-card">
                <span className="font-mono text-[11px] font-black text-gold">{item.step}</span>
                <h3 className="mt-1 text-[13.5px] font-extrabold text-slate-900">{item.title}</h3>
                <p className="mt-1 text-[12px] leading-relaxed text-slate-600">{item.body}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* ------------------------------------------------------------- pricing --- */}
        <section id="pricing" className="border-y border-hairline bg-forest text-white">
          <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-[10.5px] font-black uppercase tracking-[0.16em] text-gold-soft/90">
                  Pricing
                </p>
                <h2 className="mt-1.5 text-[24px] font-black tracking-tight sm:text-[30px]">
                  One flat monthly price per agency
                </h2>
                <p className="mt-2 max-w-xl text-[12.5px] leading-relaxed text-white/75">
                  Priced per workspace, not per unit or per tenant. Start with {TRIAL_DAYS} days of
                  full access on every plan — no card details are collected in the app.
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-[11px] font-bold text-gold-soft ring-1 ring-white/15">
                <Wallet className="h-3.5 w-3.5" aria-hidden /> M-Pesa · bank transfer · invoice
              </span>
            </div>

            <div className="mt-6 grid gap-3 sm:grid-cols-3">
              {PLANS.map((plan) => (
                <article
                  key={plan.tier}
                  className={`flex flex-col rounded-2xl border p-4 ${
                    plan.highlighted
                      ? "border-gold/60 bg-white text-slate-900 shadow-2xl"
                      : "border-white/15 bg-white/5 text-white"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className={`text-[14px] font-black ${plan.highlighted ? "text-forest" : "text-white"}`}>
                        {plan.name}
                      </h3>
                      <p
                        className={`text-[10px] font-bold uppercase tracking-[0.12em] ${
                          plan.highlighted ? "text-accent" : "text-gold-soft/80"
                        }`}
                      >
                        {plan.units}
                      </p>
                    </div>
                    {plan.highlighted && (
                      <span className="rounded-full bg-gold-soft px-2 py-0.5 text-[9px] font-black uppercase tracking-wide text-gold">
                        Most popular
                      </span>
                    )}
                  </div>

                  <p className="mt-3 flex items-baseline gap-1">
                    <span className={`text-[26px] font-black ${plan.highlighted ? "text-forest" : "text-white"}`}>
                      {plan.priceLabel}
                    </span>
                    <span className={`text-[11px] font-semibold ${plan.highlighted ? "text-slate-500" : "text-white/60"}`}>
                      /month
                    </span>
                  </p>
                  <p className={`mt-1 text-[11.5px] leading-relaxed ${plan.highlighted ? "text-slate-600" : "text-white/70"}`}>
                    {plan.blurb}
                  </p>

                  <ul className="mt-3 flex-1 space-y-1 text-[11.5px]">
                    {plan.features.map((feature) => (
                      <li key={feature} className="flex items-start gap-1.5">
                        <CheckCircle2
                          className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${plan.highlighted ? "text-collected" : "text-gold-soft"}`}
                          aria-hidden
                        />
                        <span className={plan.highlighted ? "text-slate-700" : "text-white/85"}>{feature}</span>
                      </li>
                    ))}
                  </ul>

                  <Link
                    href="/signup"
                    className={`mt-4 inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-[12px] font-black transition ${
                      plan.highlighted
                        ? "bg-forest text-white hover:bg-accent"
                        : "border border-white/25 bg-white/10 text-white hover:bg-white/20"
                    }`}
                  >
                    Start free trial <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                </article>
              ))}
            </div>

            <p className="mt-4 text-[11px] leading-relaxed text-white/60">{PLATFORM_TRIAL_NOTE}</p>
          </div>
        </section>

        {/* ------------------------------------------------------- trust/eyebrow --- */}
        <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
          <div className="grid gap-3 sm:grid-cols-3">
            {[
              {
                icon: Receipt,
                title: "Paper that stands up",
                body: "A4 receipts carry the brand stamp, verification code, stage watermark and approval trail — plus an 80mm thermal copy for a phone printer.",
              },
              {
                icon: Landmark,
                title: "Landlord-ready statements",
                body: "Gross collected, commission, deductions and net remittance per plot, with the commission proof code recorded against each payout.",
              },
              {
                icon: FileText,
                title: "Agreements that sign themselves",
                body: "Digital management agreements with typed or drawn signatures, an immutable SHA-256 hash, and an A4 copy both sides can print.",
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="rounded-2xl border border-hairline bg-white p-4 shadow-card">
                  <Icon className="h-5 w-5 text-accent" aria-hidden />
                  <h3 className="mt-2 text-[13px] font-extrabold text-slate-900">{item.title}</h3>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-slate-600">{item.body}</p>
                </div>
              );
            })}
          </div>
        </section>

        {/* ----------------------------------------------------------------- faq --- */}
        <section id="faq" className="border-t border-hairline bg-white/70">
          <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6">
            <p className="text-[10.5px] font-black uppercase tracking-[0.16em] text-accent">FAQ</p>
            <h2 className="mt-1.5 text-[24px] font-black tracking-tight text-forest sm:text-[30px]">
              Questions agencies ask before signing up
            </h2>

            <div className="mt-5 divide-y divide-hairline overflow-hidden rounded-2xl border border-hairline bg-white">
              {FAQS.map((faq) => (
                <details key={faq.q} className="group px-4 py-3">
                  <summary className="flex cursor-pointer items-center justify-between gap-3 text-[13px] font-extrabold text-slate-900 marker:content-['']">
                    {faq.q}
                    <span className="text-accent transition group-open:rotate-45" aria-hidden>
                      +
                    </span>
                  </summary>
                  <p
                    className="mt-2 text-[12px] leading-relaxed text-slate-600"
                    dangerouslySetInnerHTML={{ __html: faq.a }}
                  />
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ------------------------------------------------------------- final CTA --- */}
        <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
          <div className="rounded-3xl border border-hairline bg-white p-6 shadow-lg sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-5">
              <div className="max-w-xl">
                <h2 className="text-[22px] font-black tracking-tight text-forest sm:text-[26px]">
                  Open your own workspace today
                </h2>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-600">
                  Your agency gets its own isolated workspace on an empty ledger — no Ambua Nest
                  Realty plots, tenants or super-admin access. {TRIAL_DAYS} days of full access,
                  then read-only until you activate a plan.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href="/signup"
                  className="inline-flex items-center gap-2 rounded-xl bg-forest px-4 py-3 text-[13px] font-black text-white shadow-md transition hover:bg-accent"
                >
                  Start {TRIAL_DAYS}-Day Free Trial <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
                <Link
                  href="/login"
                  className="inline-flex items-center gap-2 rounded-xl border border-hairline-strong bg-white px-4 py-3 text-[13px] font-bold text-slate-700 transition hover:bg-group"
                >
                  Agency Sign In
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* --------------------------------------- about & founder (migration 0033) --- */}
      <FounderProfileSection profile={founder} />

      {/* ---------------------------------------------------------------- footer --- */}
      <footer className="border-t border-hairline bg-forest text-white/75">
        <div className="mx-auto grid max-w-6xl gap-6 px-4 py-8 sm:px-6 lg:grid-cols-[1.4fr_1fr_1fr]">
          <div>
            <div className="flex items-center gap-2.5">
              {emblem}
              <span className="text-[13px] font-black tracking-tight text-white">Ambua Nest Realty</span>
            </div>
            <p className="mt-2 max-w-sm text-[11.5px] leading-relaxed">
              Rent, water and commission management for Kenyan property agencies. Built and run
              from Eldoret, Uasin Gishu County.
            </p>
            <p className="mt-2 text-[10.5px] leading-relaxed text-white/55">
              Reg: BN-P7SEBWY7 · KRA PIN: A017460595Z · BRS validation by SMS to 21546
              <br />
              Floor 001, Room 001, Langas Road, P.O. Box 30100-30100, Eldoret
            </p>
          </div>

          <nav aria-label="Product" className="text-[11.5px]">
            <p className="text-[10px] font-black uppercase tracking-[0.14em] text-gold-soft/80">Product</p>
            <ul className="mt-2 space-y-1.5">
              <li><a href="#features" className="hover:text-white">Features</a></li>
              <li><a href="#pricing" className="hover:text-white">Pricing</a></li>
              <li><a href="#how" className="hover:text-white">How it works</a></li>
              <li><a href="#faq" className="hover:text-white">FAQ</a></li>
            </ul>
          </nav>

          <nav aria-label="Account" className="text-[11.5px]">
            <p className="text-[10px] font-black uppercase tracking-[0.14em] text-gold-soft/80">Account</p>
            <ul className="mt-2 space-y-1.5">
              <li><Link href="/signup" className="hover:text-white">Start free trial</Link></li>
              <li><Link href="/login" className="hover:text-white">Agency sign in</Link></li>
              <li>
                <a href="tel:+254722712935" className="hover:text-white">+254 722 712 935</a>
              </li>
              <li>
                <a href="mailto:eldorethousefinder.helpdesk@gmail.com" className="hover:text-white">
                  Email support
                </a>
              </li>
            </ul>
          </nav>
        </div>

        <div className="border-t border-white/10 px-4 py-3 text-center text-[10px] text-white/50 sm:px-6">
          © {new Date().getFullYear()} Ambua Nest Realty. All rights reserved. · Rent: the Paybill /
          Account confirmed for your unit · Penalties &amp; agency fees: Till 9597373 (Beavon Atambo)
        </div>
      </footer>
    </div>
  );
}
