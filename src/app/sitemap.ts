import type { MetadataRoute } from "next";

/**
 * sitemap.xml — public marketing routes only.
 *
 * `/` and `/signup` are the only indexable pages, so they are the only entries.
 * Private app routes are deliberately absent; they are additionally disallowed
 * in robots.txt and carry `noindex` headers.
 */
const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://ambua-nest-rent-system.onrender.com").replace(/\/+$/, "");

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date();

  return [
    {
      url: `${SITE_URL}/`,
      lastModified,
      changeFrequency: "weekly",
      priority: 1,
    },
    {
      url: `${SITE_URL}/houses`,
      lastModified,
      changeFrequency: "hourly",
      priority: 0.9,
    },
    {
      url: `${SITE_URL}/signup`,
      lastModified,
      changeFrequency: "monthly",
      priority: 0.8,
    },
  ];
}
