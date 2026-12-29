import React from "react";
import {
  BadgeCheck,
  Globe,
  MapPin,
  Music2,
  Phone,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { loadFounderProfile, type FounderProfile } from "@/lib/founder-profile";

/**
 * Public "About Ambua Nest Realty & Meet the Founder" block (migration 0033).
 *
 * Server component: reads the platform owner's `agencies` row and renders the
 * founder name, title, bio, city/county, social accounts and the two payment
 * rails (landlord rent rail is per property; the agency till is for penalties,
 * viewing/commitment fees and agency charges).
 */
function SocialIcon({ platform }: { platform: string }) {
  if (platform === "facebook") return <Globe className="h-3.5 w-3.5" aria-hidden />;
  if (platform === "tiktok") return <Music2 className="h-3.5 w-3.5" aria-hidden />;
  return <BadgeCheck className="h-3.5 w-3.5" aria-hidden />;
}

export async function FounderProfileSection({
  profile,
  className = "",
}: {
  /** Skip the query when the page already loaded the profile. */
  profile?: FounderProfile;
  className?: string;
}) {
  const data = profile ?? (await loadFounderProfile());

  return (
    <section
      id="about"
      aria-labelledby="founder-heading"
      className={`mx-auto max-w-6xl px-4 py-12 sm:px-6 ${className}`}
    >
      <div className="overflow-hidden rounded-3xl border border-hairline bg-white shadow-card">
        <div className="grid gap-6 p-6 sm:p-8 lg:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
          <div className="flex flex-col items-center gap-3">
            {data.founderPhotoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={data.founderPhotoUrl}
                alt={data.founderName}
                className="h-40 w-40 rounded-2xl border border-hairline object-cover"
              />
            ) : (
              <div className="flex h-40 w-40 items-center justify-center rounded-2xl bg-forest text-4xl font-black text-white">
                {data.founderName
                  .split(/\s+/)
                  .map((part) => part[0])
                  .filter(Boolean)
                  .slice(0, 2)
                  .join("")
                  .toUpperCase()}
              </div>
            )}
            <div className="text-center">
              <p className="text-[15px] font-black text-forest">{data.founderName}</p>
              <p className="text-[11.5px] font-semibold text-slate-600">{data.founderTitle}</p>
              {data.cityCounty ? (
                <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-slate-500">
                  <MapPin className="h-3 w-3" aria-hidden />
                  {data.cityCounty}
                </p>
              ) : null}
            </div>
          </div>

          <div className="min-w-0">
            <p className="text-[10.5px] font-black uppercase tracking-[0.16em] text-accent">
              About {data.agencyName}
            </p>
            <h2
              id="founder-heading"
              className="mt-1.5 text-[22px] font-black tracking-tight text-forest sm:text-[28px]"
            >
              About {data.agencyName} &amp; Meet the Founder
            </h2>
            <p className="mt-3 text-[12.5px] leading-relaxed text-slate-600">{data.founderBio}</p>

            <dl className="mt-4 grid gap-2 sm:grid-cols-2">
              <div className="rounded-xl border border-hairline bg-group px-3 py-2">
                <dt className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wide text-slate-500">
                  <Phone className="h-3 w-3" aria-hidden /> Agency desk
                </dt>
                <dd className="text-[12.5px] font-bold text-slate-900">{data.agencyPhone}</dd>
              </div>
              <div className="rounded-xl border border-hairline bg-group px-3 py-2">
                <dt className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wide text-slate-500">
                  <Smartphone className="h-3 w-3" aria-hidden /> Penalties &amp; agency fees
                </dt>
                <dd className="text-[12.5px] font-bold text-slate-900">
                  M-Pesa Till {data.agencyTill} ({data.tillOwner})
                </dd>
              </div>
            </dl>

            <p className="mt-2 inline-flex items-center gap-1 text-[11px] text-slate-500">
              <ShieldCheck className="h-3 w-3 text-emerald-700" aria-hidden />
              Rent goes to the landlord or agency Paybill printed on each verified unit — never to
              the agency till.
            </p>

            {data.socialLinks.length ? (
              <div className="mt-4 flex flex-wrap gap-2">
                {data.socialLinks.map((link) => (
                  <a
                    key={`${link.platform}-${link.url}`}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-full border border-hairline-strong bg-white px-3 py-1.5 text-[11px] font-bold text-slate-700 transition hover:bg-group"
                  >
                    <SocialIcon platform={link.platform} />
                    {link.label}
                  </a>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
