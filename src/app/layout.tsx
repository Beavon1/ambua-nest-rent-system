import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import localFont from "next/font/local";
import "./globals.css";
import { ServiceWorkerRegistration } from "@/components/ServiceWorkerRegistration";
import { SessionRefreshProvider } from "@/components/SessionRefreshProvider";
import { PortalAiAssistant } from "@/components/PortalAiAssistant";

/**
 * Self-hosted fonts (same typefaces as before, served from npm packages
 * instead of fonts.googleapis.com): production builds no longer depend on
 * Google Fonts being reachable at build time — `npm run build` works offline
 * and on CI without a fonts proxy.
 */
const plusJakarta = localFont({
  src: [
    {
      path: "../../node_modules/@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-400-normal.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "../../node_modules/@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-500-normal.woff2",
      weight: "500",
      style: "normal",
    },
    {
      path: "../../node_modules/@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-600-normal.woff2",
      weight: "600",
      style: "normal",
    },
    {
      path: "../../node_modules/@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-700-normal.woff2",
      weight: "700",
      style: "normal",
    },
    {
      path: "../../node_modules/@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-800-normal.woff2",
      weight: "800",
      style: "normal",
    },
  ],
  variable: "--font-sans",
  display: "swap",
});

const jetbrainsMono = localFont({
  src: [
    {
      path: "../../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "../../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-500-normal.woff2",
      weight: "500",
      style: "normal",
    },
    {
      path: "../../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-600-normal.woff2",
      weight: "600",
      style: "normal",
    },
    {
      path: "../../node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2",
      weight: "700",
      style: "normal",
    },
  ],
  variable: "--font-mono",
  display: "swap",
});

const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://ambua-nest-rent-system.onrender.com").replace(/\/+$/, "");

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Ambua Nest Realty — Rent & M-Pesa Management Software for Kenyan Agencies",
    template: "%s · Ambua Nest Realty",
  },
  description:
    "Rent management software for Kenyan property agencies: M-Pesa rent reconciliation, commission landlord statements, caretaker, landlord and tenant portals, and A4 or 80mm stamped receipts. 30-day free trial, no card required.",
  applicationName: "Ambua Nest Realty",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "48x48" },
      { url: "/favicon.svg", type: "image/svg+xml" },
    ],
    apple: "/apple-touch-icon.png",
  },
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Ambua Nest Realty" },
  authors: [{ name: "Ambua Nest Realty" }],
  creator: "Ambua Nest Realty",
  publisher: "Ambua Nest Realty",
  category: "business",
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    siteName: "Ambua Nest Realty",
    locale: "en_KE",
    url: "/",
  },
  twitter: { card: "summary_large_image" },
  // Default to noindex everywhere; the two public marketing routes opt back in
  // (`src/app/page.tsx` and `src/app/signup/page.tsx`).
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0F3D2E",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${plusJakarta.variable} ${jetbrainsMono.variable}`}
    >
      <body className="min-h-screen bg-[#F8FAFC] font-sans text-slate-900 antialiased selection:bg-emerald-100 selection:text-emerald-950">
        <ServiceWorkerRegistration />
        <SessionRefreshProvider>{children}</SessionRefreshProvider>
        <PortalAiAssistant />
      </body>
    </html>
  );
}
