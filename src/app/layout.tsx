import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-sans",
  weight: ["400", "500", "600", "700", "800"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  weight: ["400", "500", "600", "700"],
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
    "Rent management software for Kenyan property agencies: M-Pesa rent reconciliation, 5%–6% commission landlord statements, caretaker, landlord and tenant portals, and A4 or 80mm stamped receipts. 30-day free trial, no card required.",
  applicationName: "Ambua Nest Realty Rent Management System",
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
  themeColor: "#064E3B",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${plusJakarta.variable} ${jetbrainsMono.variable}`}
    >
      <body className="min-h-screen bg-[#F8FAFC] font-sans text-slate-900 antialiased selection:bg-emerald-100 selection:text-emerald-950">
        {children}
      </body>
    </html>
  );
}
