import type { Metadata } from "next";
import Link from "next/link";
import { OnboardingForm } from "@/components/OnboardingForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Start your 30-day free trial — Ambua Nest Realty",
  description:
    "Start a 30-day free trial of the Ambua Nest Realty Property & Rent Management System — tenant records, M-Pesa rent collection, water billing and official receipts.",
};

export default function OnboardingPage() {
  return (
    <main className="min-h-screen bg-slate-50 px-3 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto mb-4 flex w-full max-w-5xl items-center justify-between">
        <Link href="/" className="text-xs font-extrabold text-[#064E3B]">
          ← Ambua Nest Realty
        </Link>
        <p className="text-[11px] text-slate-500">
          Trial signup · no card required
        </p>
      </div>
      <OnboardingForm />
      <p className="mx-auto mt-6 max-w-5xl text-center text-[10px] text-slate-400">
        Ambua Nest Realty · Reg BN-P7SEBWY7 · KRA PIN A017460595Z · BRS validation by SMS
        to 21546. Your 30-day trial starts after this form is submitted.
      </p>
    </main>
  );
}
