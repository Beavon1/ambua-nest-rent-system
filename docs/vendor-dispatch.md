# Multi-agency repair routing & vendor dispatch (migration 0032)

Ambua Nest Realty lets every agency mix two **independent** money flows and lets
every landlord choose which one applies to their own property:

| Setting | Values | Meaning |
| --- | --- | --- |
| Rent collection flow | `direct_to_landlord`, `agency_collected` | Who receives the rent |
| Service provider payment | `landlord_direct`, `deduct_from_remittance`, `agency_advance` | Who pays the fundi, and how the agency recovers it |

They are deliberately independent: a landlord may collect rent directly and
still have the agency deduct a repair from a remittance it holds, and an
agency-collected property may leave repairs entirely to the landlord.

Brand: **Ambua Nest Realty** only. Primary desk: **0722712935**. Single rooms
are out of scope. M-Pesa **Till 9597373**, the 5%–6% commission engine, the
viewing/commitment fee and all receipt logic are **not modified** by this
module — every change in 0032 is additive.

## Schema (all idempotent, savepoint-guarded)

Runtime mirror: `src/db/vendor-dispatch-ddl.ts`; SQL copy:
`drizzle/0032_vendor_dispatch.sql`. Executed by the startup bootstrap
(`VENDOR_DISPATCH_DDL`) and by the targeted lazy repair
(`ensureVendorDispatchSchema` / `withVendorDispatchDatabaseReady`).

**`agencies` (= workspaces)** — defaults:

- `default_rent_collection_mode` — `direct_to_landlord` | `agency_collected`, NOT NULL, default `direct_to_landlord`. Backfilled once from the legacy `collection_mode_default` so a deploy never flips a live workspace, and kept in lockstep on write.
- `default_repair_settlement_mode` — `landlord_direct` | `deduct_from_remittance` | `agency_advance`, default `landlord_direct`.
- `auto_approve_repair_limit_kes` — numeric, default `0` (0 = never auto-approve).

**`plots` (= properties)** — nullable overrides, `NULL` means *follow the workspace*:

- `rent_collection_mode`, `repair_settlement_mode`, `auto_approve_repair_limit_kes`
- `default_vendor_id` (FK → `vendors.id`, `ON DELETE SET NULL`)
- `auto_dispatch_assigned_vendor` — boolean, default `true`

The legacy `plots.collection_mode` is adopted only where the property actually
disagreed with its workspace default, so inherited properties keep following the
workspace when the default later changes.

**`vendors`** — one fundi directory per workspace (`workspace_id`):
`id`, `workspace_id`, `landlord_id` (`''` = agency-wide fundi, otherwise the
landlord's canonical phone key), `landlord_name`, `name`, `trade`
(`plumbing|electrical|carpentry|painting|general`), `phone`, `area`,
`is_active`, `created_at`, `updated_at`.

**`maintenance_requests` (= tickets)**:
`vendor_id`, `estimated_cost_kes`, `actual_cost_kes`, `agent_notified_at`,
`landlord_notified_at`, `vendor_dispatched_at`,
`landlord_approval_status`
(`pending` | `approved` | `auto_approved_under_limit` | `landlord_self_handling`),
`settlement_mode` — snapshotted when the ticket is created and only changeable
through an explicit office action.

## Resolution rules

`effectiveRepairRules(plot, agency)` in `src/lib/repair-routing.ts` is the single
resolver: `property override ?? workspace default`. The portal, the tickets
console and the payout statement all read it, so they cannot disagree.
`resolvePlotTerms()` prefers the new rent-flow columns and falls back to the
legacy ones, which is what keeps statements and commission unchanged for
existing plots.

**Vendor lookup priority** (`pickVendorByPriority`):

1. the landlord's own fundi matching the repair's trade,
2. the property's `default_vendor_id`,
3. an agency fundi matching the trade (area is a tie-breaker).

## Ticket lifecycle

On `POST /api/portal/[token]/maintenance` the ticket is created, the settlement
mode is snapshotted, and `routeNewRepairTicket()` fans out:

1. **Agency admin/agent** — in-app notification + FCM push + WhatsApp queue
   message with unit, tenant phone, description, photo URLs and the active modes.
2. **Landlord** — in-app notification plus a WhatsApp queue message with the
   photo URL and a summary. While the ticket is pending the message asks them to
   choose **Approve Agency Fundi** or **I Will Send My Own Fundi** in
   `/portal/landlord/[token]`.
3. **Service provider** — only when actually dispatched: unit, tenant contact,
   photo URL, settlement instruction, then the agency and landlord are told.

Auto-approval (`auto_approved_under_limit` + immediate dispatch) happens only
when the settlement mode is not `landlord_direct`, a fundi was resolved,
`auto_dispatch_assigned_vendor` is on and the estimate is within the effective
limit. Otherwise the ticket stays `pending` for the landlord. A ticket reported
without a quote counts as KES 0 — with a non-zero limit and auto-dispatch on the
fundi is sent to inspect and quote, and the office records the quote/final cost
on the ticket (that figure is what the statement deducts).

Landlord decisions live in **one** place, `POST /api/portal/[token]/maintenance/[id]`
(`approve_agency_fundi` | `landlord_self_handling`). When the office had already
released the ticket (`pending_landlord_approval` in the submission envelope),
`vendor-dispatch.ts` mirrors the decision into that envelope, and an approval
taken in `/api/portal/[token]/approvals` releases the fundi through the same
code path — the two screens can never disagree.

## API surface

| Route | Purpose |
| --- | --- |
| `GET/POST /api/vendors` | fundi directory (`?landlordId=`, `?trade=`, `?includeInactive=1`) |
| `PATCH/DELETE /api/vendors/[id]` | edit / retire a fundi |
| `GET /api/maintenance` | `{ tickets, vendors, categories, defaults }`, tickets carry signed `photoUrls` |
| `PATCH /api/maintenance/[id]` | `dispatch`, `reassign`, `settlement_mode`, `costs`, `resolve`, `reopen`, `request_landlord_approval` |
| `POST /api/portal/[token]/maintenance/[id]` | landlord's Approve / Send-my-own-fundi decision |
| `GET /api/maintenance-photos/[ticketId]/[photoId]` | signed photo stream (`exp`, `sig`, 30-day TTL) |

Money-routing writes (rent flow, settlement mode, auto-approve limit) require
`edit_commission`; a `default_vendor_id` is validated against the caller's own
workspace.

## Statements

`loadRepairStatement()` in `src/lib/payout-statement.ts` feeds
`/api/payouts/statement` and `/api/portal/[token]/payout-statement` (JSON, text
summary and PDF):

- `landlord_direct` → **informational**: listed, never deducted, commission unchanged.
- `deduct_from_remittance` → deducted from the collected rent before the net payout.
- `agency_advance` → reimbursable agency expense beside commission.

`statement.amount` itself is untouched; the repair block carries
`netPayableAfterRepairs` (agency-collected) and `claimAfterRepairs` (landlord
collects), and the statement screen/PDF show those totals when repair activity
exists.

## UI entry points

- **Settings → Repair routing** (`WorkspaceRepairRoutingCard`): workspace
  defaults, owner-only save.
- **Plot/Property edit** (`PlotModal` → `RepairRoutingFields`): per-property
  overrides, including the default fundi and the auto-dispatch toggle.
- **Repairs & Fundis** tab (`RepairsAndVendorsSection`): ticket console with
  one-click Dispatch/Reassign, quote and final cost, settlement override
  (owner), resolve/reopen, photo thumbnails, plus the fundi directory.
- **Landlord portal** (`PortalTokenWorkspace`): settlement label, fundi, quote
  and the two quick actions while a ticket is pending.

## Verification

```
npx tsc --noEmit          # clean
npm run lint              # 0 errors
npm run check:ddl         # idempotency guard passes
npm run verify:bootstrap  # needs DATABASE_URL (not runnable in CI sandbox)
```
