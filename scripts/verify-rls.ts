import { pool } from "../src/db";

async function main() {
  const client = await pool.connect();
  try {
    const marker = await client.query("SELECT value FROM schema_meta WHERE key='rls_enabled'");
    if (marker.rows[0]?.value !== "true") throw new Error("schema_meta.rls_enabled is not true; run the application bootstrap first");
    const state = await client.query(`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN ('plots','tenants','payments','portal_access_links','portal_access_codes','auth_sessions')`);
    const violations = state.rows.filter((row) => !row.relrowsecurity || !row.relforcerowsecurity);
    if (violations.length) throw new Error(`RLS not enabled and forced on: ${violations.map((row) => row.relname).join(", ")}`);
    console.log(`RLS verified on ${state.rows.length} key tables.`);
  } finally { client.release(); await pool.end(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
