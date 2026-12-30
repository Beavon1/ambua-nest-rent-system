export function HowHouseBrowsingAndScoutWorks() {
  return (
    <section
      id="how-it-works"
      className="mx-auto max-w-5xl px-6 py-14 text-slate-900"
    >
      <div className="max-w-2xl">
        <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
          House Browsing &amp; Field Scouting
        </p>
        <h2 className="mt-2 text-2xl font-bold">
          How house browsing and scout work work on Ambua Nest Realty
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          Built for Eldoret rentals—connecting tenants, landlords, and field
          scouts with clear viewing terms and M-Pesa tracking.
        </p>
      </div>

      <div className="mt-8 grid gap-6 md:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h3 className="text-base font-semibold">
            1. House Browsing &amp; Viewings
          </h3>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-slate-700">
            <li>
              <strong>Browse or request:</strong> Check listed bedsitters,
              one-bedroom units, and commercial shops (single rooms are not
              supported), or submit a custom house request.
            </li>
            <li>
              <strong>Commitment fee &amp; booking:</strong> Confirm custom
              scouting with a commitment fee and lock in your viewing slot.
            </li>
            <li>
              <strong>Viewing &amp; cancellation policy:</strong> Applicable
              viewing fees are shared upfront; if a client cancels after the
              scout arrives at the meeting point, time and transport costs
              apply.
            </li>
          </ol>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h3 className="text-base font-semibold">
            2. Scout &amp; Field Agent Workflow
          </h3>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-slate-700">
            <li>
              <strong>Sign in to Scout Portal:</strong> Access active house
              requests, opt-in matches, and property assignments.
            </li>
            <li>
              <strong>Verify on the ground:</strong> Upload accurate unit status,
              photos, and viewing outcomes from the field.
            </li>
            <li>
              <strong>Settle cleanly:</strong> Payments and commissions stay
              tied to verified records—M-Pesa Till <strong>9597373</strong>{" "}
              (registered under Beavon Atambo) or desk{" "}
              <strong>0722712935</strong>.
            </li>
          </ol>
        </div>
      </div>
    </section>
  );
}
