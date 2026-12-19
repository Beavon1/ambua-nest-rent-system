export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const { ensureDatabaseReady, BOOTSTRAP_VERSION } = await import(
        "./db/bootstrap"
      );
      await ensureDatabaseReady();
      console.log(
        `[Ambua Nest Realty] PostgreSQL schema verified and ready (bootstrap ${BOOTSTRAP_VERSION}).`
      );
    } catch (error) {
      console.error(
        "[Ambua Nest Realty] Startup DB bootstrap deferred to first request:",
        error instanceof Error ? error.message : error
      );
    }
  }
}
