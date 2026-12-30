export default function PrivacyPolicyPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-12 text-slate-900">
      <h1 className="text-3xl font-bold">Privacy Policy — Ambua Nest Realty</h1>
      <p className="mt-2 text-sm text-slate-600">
        Effective date: December 30, 2026 · Eldoret, Uasin Gishu County, Kenya
      </p>

      <section className="mt-8 space-y-4 text-sm leading-6">
        <p>
          Ambua Nest Realty respects your privacy and handles personal data in
          accordance with Kenya&apos;s Data Protection Act, 2019.
        </p>

        <h2 className="text-lg font-semibold">1. Information We Collect</h2>
        <p>
          We may collect your name, phone number, email address, unit/house
          number, tenancy or house-hunting inquiries, M-Pesa payment references
          for rent reconciliation, and WhatsApp support messages.
        </p>

        <h2 className="text-lg font-semibold">2. How We Use Information</h2>
        <p>
          We use this information to operate the Ambua Nest Realty rental and
          scouting portal, issue receipts, coordinate viewings, and respond to
          support requests. We do not sell or rent personal data to third
          parties.
        </p>

        <h2 className="text-lg font-semibold">3. Data Deletion &amp; Contact</h2>
        <p>
          To request deletion of your account or WhatsApp inquiry records, visit{" "}
          <a className="underline" href="/data-deletion">
            /data-deletion
          </a>{" "}
          or contact Beavon Atambo at{" "}
          <a className="underline" href="mailto:beavonatambo@gmail.com">
            beavonatambo@gmail.com
          </a>{" "}
          or +254 722 712 935.
        </p>
      </section>
    </main>
  );
}
