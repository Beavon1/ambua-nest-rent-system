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

const globalForDb = globalThis as typeof globalThis & {
  __ambuaNestPostgresqlPool?: Pool;
};

export const pool =
  globalForDb.__ambuaNestPostgresqlPool ??
  new Pool({
    connectionString: databaseUrl,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
  });

globalForDb.__ambuaNestPostgresqlPool = pool;

export const db = drizzle(pool, { schema });
export { schema };
