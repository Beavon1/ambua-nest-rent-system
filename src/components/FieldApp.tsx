"use client";

import { useSyncExternalStore } from "react";
import { FieldWork } from "./FieldWork";

const LINK = /^\/portal\/caretaker\/([A-Za-z0-9_-]{24,200})\/?$/;
const subscribe = () => () => undefined;

/**
 * The offline copy of this page also answers for a caretaker's link and the
 * dashboard, so the address decides whose work it shows.
 */
export function FieldApp() {
  const path = useSyncExternalStore(
    subscribe,
    () => window.location.pathname,
    () => ""
  );
  const token = path.match(LINK)?.[1];
  return (
    <main className="mx-auto min-h-screen w-full max-w-2xl bg-canvas px-4 py-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <p className="text-sm font-bold text-forest">Ambua Nest Realty</p>
        {/* A full load, so the live page replaces the offline copy. */}
        <a
          href={token ? path : "/dashboard"}
          className="tap-target inline-flex items-center text-sm font-semibold text-forest underline"
        >
          {token ? "Open full page" : "Open dashboard"}
        </a>
      </div>
      {path ? <FieldWork token={token} /> : null}
    </main>
  );
}
