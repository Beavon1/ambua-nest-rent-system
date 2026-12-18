import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

function shouldUseSsl(connectionString: string): boolean {
  if (process.env.DATABASE_SSL === "false") return false;
  if (process.env.DATABASE_SSL === "true") return true;
  if (
    connectionString.includes("sslmode=require") ||
    connectionString.includes("sslmode=no-verify") ||
    connectionString.includes("ssl=true")
  ) {
    return true;
  }
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname.toLowerCase();
    const isLocalHost =
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.endsWith(".local");
    return process.env.NODE_ENV === "production" && !isLocalHost;
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

const useSsl = shouldUseSsl(databaseUrl);

/**
 * TLS verification policy.
 *
 * Historically every SSL connection used `rejectUnauthorized: false`, which
 * accepts ANY certificate and makes the connection trivially interceptable.
 * Verification is now enabled whenever a CA bundle is supplied:
 *
 *   DATABASE_SSL_CA="-----BEGIN CERTIFICATE-----..."   (\n allowed)
 *
 * `DATABASE_SSL_REJECT_UNAUTHORIZED=true|false` overrides the decision
 * explicitly. Without a CA the previous behaviour is kept so existing Render
 * deployments keep connecting, but a warning is logged once at startup.
 */
const sslCa = process.env.DATABASE_SSL_CA?.replace(/\\n/g, "\n").trim();
const rejectUnauthorized =
  process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === "true"
    ? true
    : process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === "false"
    ? false
    : Boolean(sslCa);

if (useSsl && !rejectUnauthorized) {
  console.warn(
    "[db] Postgres TLS is encrypted but the server certificate is NOT verified. " +
      "Set DATABASE_SSL_CA (and optionally DATABASE_SSL_REJECT_UNAUTHORIZED=true) to enable verification."
  );
}

const globalForDb = globalThis as typeof globalThis & {
  __ambuaNestPostgresqlPool?: Pool;
};

export const pool =
  globalForDb.__ambuaNestPostgresqlPool ??
  new Pool({
    connectionString: databaseUrl,
    ssl: useSsl
      ? {
          rejectUnauthorized,
          ...(sslCa ? { ca: sslCa } : {}),
        }
      : undefined,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
  });

globalForDb.__ambuaNestPostgresqlPool = pool;

export const db = drizzle(pool, { schema });
export { schema };
