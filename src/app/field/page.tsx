import type { Metadata } from "next";
import { FieldApp } from "@/components/FieldApp";

// This page holds no private data: the phone keeps it for use without a signal.
export const dynamic = "force-static";
export const metadata: Metadata = {
  title: "Field work",
  robots: { index: false, follow: false },
};

export default function FieldPage() {
  return <FieldApp />;
}
