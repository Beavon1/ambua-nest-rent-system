/**
 * Regression coverage for the Scout Portal's "Open Requests — Client Requests
 * Board" (`GET /api/house-requests`), including the verified-scout 500 caused
 * by invalid PostgreSQL `= ANY(($1, $2))` scoping SQL.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { and, eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { houseRequests } from "../src/db/schema";
import {
  boardFailureReason,
  canViewClientRequests,
  scoutAreaCondition,
  scoutOperatingAreas,
} from "../src/lib/marketplace/house-request-board";

const read = (path: string) => readFileSync(path, "utf8");
const dialect = new PgDialect();

test("verified scout area scoping emits valid PostgreSQL (no ANY of a row constructor)", () => {
  const condition = scoutAreaCondition({
    eldoretAreas: ["Pioneer", "Langas"],
    operatingEstates: ["Elgon View", "Pioneer"],
  });
  if (!condition) throw new Error("a scout with declared areas must get a scoping predicate");

  const query = dialect.sqlToQuery(and(eq(houseRequests.status, "open"), condition)!);
  assert.doesNotMatch(query.sql, /ANY\(\(\$/, "Drizzle JS arrays must never be passed to ANY()");
  assert.match(query.sql, /"house_requests"\."area" in \(\$[0-9]+, \$[0-9]+, \$[0-9]+\)/);
  assert.match(query.sql, /"house_requests"\."estate" in \(/);
  assert.match(query.sql, /\$[0-9]+ = ANY\("house_requests"\."preferred_areas"\)/);
  assert.equal(query.params.filter((p) => p === "Pioneer").length, 3);
  assert.ok(query.params.includes("Elgon View"));
  assert.ok(query.params.includes("Langas"));
});

test("a scout with no declared operating areas stays strictly isolated", () => {
  assert.equal(scoutAreaCondition({ eldoretAreas: [], operatingEstates: [] }), null);
  assert.equal(scoutAreaCondition(null), null);
  assert.deepEqual(
    scoutOperatingAreas({ eldoretAreas: [" Pioneer ", "", null as unknown as string], operatingEstates: ["Pioneer", "Langas"] }),
    ["Pioneer", "Langas"]
  );
});

test("board authorization allows the platform owner and verified scouts only", () => {
  assert.equal(canViewClientRequests({ isAdmin: true, agent: null }), true);
  assert.equal(canViewClientRequests({ isAdmin: false, agent: { verificationStatus: "verified" } }), true);
  for (const status of ["pending", "flagged", "suspended", ""]) {
    assert.equal(canViewClientRequests({ isAdmin: false, agent: { verificationStatus: status } }), false, status);
  }
  assert.equal(canViewClientRequests({ isAdmin: false, agent: null }), false);
});

test("board failure reason is metadata-only and never carries raw errors or phone numbers", () => {
  assert.equal(boardFailureReason({ code: "42883", message: "operator does not exist: 0712345678" }), "error_code:42883");
  assert.equal(boardFailureReason({ cause: { code: "42P01" }, message: "relation missing" }), "error_code:42P01");
  assert.equal(boardFailureReason(new Error("secret says 0712345678")), "Error");
  assert.equal(boardFailureReason(null), "unknown_error");
});

test("GET /api/house-requests fixes scout scoping, binds agencyId, and logs non-200 metadata", () => {
  const route = read("src/app/api/house-requests/route.ts");
  assert.match(route, /scoutAreaCondition\(agent\)/);
  assert.match(route, /withHouseAlertDatabaseReady\(/);
  assert.match(route, /resolveMarketplaceActor\(actor\)/);
  assert.match(route, /canViewClientRequests\(\{ isAdmin, agent \}\)/);
  assert.doesNotMatch(route, /= ANY\(\$\{scoutAreas\}\)/);
  assert.match(route, /console\.warn\("\[GET \/api\/house-requests\] non-200", \{ status, code, reason, countOnly \}/);
  assert.match(route, /boardFailureReason\(error\)/);
  // 0 open requests is a normal 200 empty payload, never an error response.
  assert.match(route, /Response\.json\(countOnly \? \{ count: 0 \} : \{ requests: \[\] \}/);
});

test("scout profile resolution stays scoped to the session agencyId", () => {
  const server = read("src/lib/marketplace/server.ts");
  assert.match(server, /eq\(marketplaceAgents\.id, actor\.userId\), eq\(marketplaceAgents\.agencyId, actor\.agencyId\)/);
  assert.match(server, /return scout\?\.accountType === "scout_only" \? scout : null/);
  const session = read("src/lib/session.ts");
  assert.match(session, /if \(!profile \|\| profile\.accountType !== "scout_only"\)/);
  assert.match(session, /userId: "",/);
});

test("ClientRequestsBoard logs status/reason on non-200 and keeps 0 requests as an empty state", () => {
  const tab = read("src/components/marketplace/ClientRequestsTab.tsx");
  assert.match(tab, /apiErrorDetail\(error\)/);
  assert.match(tab, /\[ClientRequestsBoard\] non-200/);
  assert.match(tab, /status,/);
  assert.match(tab, /reason: redactLogReason\(message\)/);
  assert.match(tab, /logBoardFailure\(err, "load"\)/);
  assert.match(tab, /return Array\.isArray\(res\.requests\) \? res\.requests : \[\]/);
  assert.match(tab, /setError\(""\)/);
  assert.match(tab, /requests\.length === 0 && error/);
  assert.match(tab, /No open house requests match your filters right now\./);
  assert.match(tab, /Could not load client requests\./);
  // Action errors must not trigger the board-load red banner.
  assert.match(tab, /setActionError\(errorText\(err\)\)/);
  assert.doesNotMatch(tab, /setError\(errorText\(err\)\)\s*\}\s*finally \{\s*setBusyId/);
  const portal = read("src/components/scout/ScoutPortal.tsx");
  assert.match(portal, /\[ScoutPortal\] non-200/);
});
