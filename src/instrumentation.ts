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
    // Hourly check for due rent reminders. Each step is claimed in the database,
    // so several instances or an extra cron call never send twice.
    const { runAllLadders } = await import("./lib/rent-ladder");
    const tick = () =>
      void runAllLadders().catch((error) => console.error("[rent-ladder] Run failed:", error));
    setTimeout(tick, 60_000).unref();
    setInterval(tick, 60 * 60_000).unref();
    const { runHouseAlertWorker } = await import("./lib/marketplace/house-alert-worker");
    let alertsRunning = false;
    const alertTick = async () => {
      if (alertsRunning) return;
      alertsRunning = true;
      try { await runHouseAlertWorker(25); }
      catch (error) { console.error("[house-alerts] Worker deferred:", error instanceof Error ? error.message : "unknown error"); }
      finally { alertsRunning = false; }
    };
    setTimeout(() => { void alertTick(); }, 60_000).unref();
    setInterval(() => { void alertTick(); }, 60_000).unref();
  }
}
