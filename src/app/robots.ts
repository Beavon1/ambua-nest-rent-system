import type { MetadataRoute } from "next";

/**
 * robots.txt
 *
 * Indexing is allowed ONLY for the two public marketing routes (`/` and
 * `/signup`). The console, the super-admin area, every portal and the whole API
 * surface are disallowed here *and* carry `X-Robots-Tag: noindex, nofollow`
 * headers from `src/middleware.ts`, plus per-page `robots` metadata, so an
 * accidental crawl cannot reach them even if a crawler ignores this file.
 */
const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://ambua-nest-rent-system.onrender.com").replace(/\/+$/, "");

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/", "/signup", "/houses"],
        disallow: [
          "/dashboard",
          "/dashboard/",
          "/admin",
          "/admin/",
          "/super-admin",
          "/super-admin/",
          "/portal",
          "/portal/",
          "/portal/*",
          "/api/",
          "/login",
          "/agency-login",
          "/onboarding",
          "/onboarding/",
          "/print/",
          "/verify/",
          "/agreement/",
          "/sign/",
          "/marketplace",
          "/marketplace/",
        ],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
