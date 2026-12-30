export default function DataDeletionPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-12 text-slate-900">
      <h1 className="text-3xl font-bold">
        User Data Deletion — Ambua Nest Realty
      </h1>
      <p className="mt-2 text-sm text-slate-600">
        Effective date: December 30, 2026 · Eldoret, Uasin Gishu County, Kenya
      </p>

      <section className="mt-8 space-y-4 text-sm leading-6">
        <p>
          To request deletion of your Ambua Nest Realty portal profile,
          house-hunting inquiries, or WhatsApp conversation logs, send a
          request via email or WhatsApp/phone with the phone number registered on
          your account.
        </p>

        <h2 className="text-lg font-semibold">How to Submit a Request</h2>
        <p>
          Email{" "}
          <a className="underline" href="mailto:beavonatambo@gmail.com">
            beavonatambo@gmail.com
          </a>{" "}
          with the subject line <strong>Data Deletion Request</strong>, or
          message/call <strong>+254 722 712 935</strong>.
        </p>

        <h2 className="text-lg font-semibold">Processing &amp; Retention</h2>
        <p>
          Deletion requests are reviewed and processed promptly, except for
          records that must be retained under Kenyan accounting, tax, or active
          tenancy regulations.
        </p>
      </section>
    </main>
  );
}
