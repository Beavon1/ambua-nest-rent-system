import type { Metadata } from "next";
import Link from "next/link";
import { ArrowDownToLine, Home } from "lucide-react";

export const metadata: Metadata = {
  title: "Download Ambua Nest Realty for Android",
  description: "Install Ambua Nest Realty on Android. Landlords, caretakers, tenants, and agency staff use the same app with their respective logins.",
};

export default function DownloadPage() {
  const apkUrl = process.env.NEXT_PUBLIC_ANDROID_APK_URL?.trim();
  return (
    <main className="grid min-h-screen place-items-center bg-[#F8FAFC] px-5 py-12 text-slate-900">
      <section className="w-full max-w-xl rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-sm sm:p-12">
        <div className="mx-auto mb-5 grid h-16 w-16 place-items-center rounded-2xl bg-[#064E3B] text-white"><Home size={30} aria-hidden="true" /></div>
        <p className="mb-2 text-sm font-bold uppercase tracking-wider text-[#064E3B]">Ambua Nest Realty</p>
        <h1 className="text-3xl font-black tracking-tight">Download Ambua Nest Realty for Android</h1>
        <p className="mx-auto mt-4 max-w-md leading-7 text-slate-600">Landlords, caretakers, tenants, and agency staff all use the same app with their respective logins. An internet connection is required.</p>
        {apkUrl ? (
          <a href={apkUrl} className="mt-8 inline-flex items-center gap-2 rounded-xl bg-[#064E3B] px-6 py-3 font-bold text-white hover:bg-emerald-800" rel="nofollow"><ArrowDownToLine size={19} aria-hidden="true" />Download for Android</a>
        ) : (
          <p className="mt-8 rounded-xl bg-slate-50 p-4 text-sm text-slate-600">The Android app download will be available here soon.</p>
        )}
        <p className="mt-6 text-sm text-slate-500">Already have an account? <Link href="/login" className="font-bold text-[#064E3B] underline">Sign in</Link></p>
      </section>
    </main>
  );
}
