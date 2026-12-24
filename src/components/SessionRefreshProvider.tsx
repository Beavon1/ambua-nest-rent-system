"use client";

import { useEffect, type ReactNode } from "react";

/**
 * Transparent access-token refresh for the browser.
 *
 * Access cookies are deliberately short-lived (15 min admin / 60 min portal).
 * When any same-origin API call returns 401, this provider rotates the
 * HttpOnly `ambua_refresh` cookie once via `POST /api/auth/refresh` and replays
 * the original request. On rotation reuse / logout the refresh returns 401 and
 * the user is sent to the login page. No token is ever visible to JavaScript.
 */
export function SessionRefreshProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    const originalFetch = window.fetch.bind(window);
    let refreshing: Promise<boolean> | null = null;

    const refresh = (): Promise<boolean> => {
      if (!refreshing) {
        refreshing = originalFetch("/api/auth/refresh", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
        })
          .then((res) => res.ok)
          .catch(() => false)
          .finally(() => {
            refreshing = null;
          });
      }
      return refreshing;
    };

    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const first = await originalFetch(input, init);
      if (first.status !== 401) return first;
      if (!url.startsWith("/api/") || url.startsWith("/api/auth/")) return first;
      if (!(await refresh())) return first;
      return originalFetch(input, init);
    }) as typeof window.fetch;

    return () => {
      window.fetch = originalFetch;
    };
  }, []);

  return <>{children}</>;
}
