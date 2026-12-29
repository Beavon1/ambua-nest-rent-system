"use client";

import React, { useState } from "react";

/**
 * Founder portrait with a graceful initials fallback.
 *
 * Ambua Nest Realty ships `/images/founder-beavon-atambo.png`; the value is
 * editable per workspace (`/settings/account` → Founder profile). When the URL
 * is empty, or the image fails to load (missing file, offline, bad URL), the
 * frame shows the founder's initials instead — "BA" for Beavon Atambo.
 *
 * Client component because the fallback depends on the browser's `onError`.
 */
export function FounderAvatar({
  src,
  name,
  /** Frame classes; the image always fills it with `object-cover object-top`. */
  className = "h-40 w-40",
  initialsClassName = "text-4xl",
  rounded = "rounded-2xl",
}: {
  src: string;
  name: string;
  className?: string;
  initialsClassName?: string;
  rounded?: string;
}) {
  // Remember which URL failed instead of an effect: a new URL renders again.
  const [failedSrc, setFailedSrc] = useState("");
  const url = (src ?? "").trim();
  const showImage = Boolean(url) && failedSrc !== url;
  const initials =
    (name ?? "")
      .split(/\s+/)
      .map((part) => part[0])
      .filter(Boolean)
      .slice(0, 2)
      .join("")
      .toUpperCase() || "BA";

  return (
    <div
      className={`relative overflow-hidden border border-hairline bg-forest ${rounded} ${className}`}
      data-founder-avatar={showImage ? "photo" : "initials"}
    >
      {showImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={url}
          alt={`${name || "Founder"} — founder portrait`}
          className="h-full w-full object-cover object-top"
          onError={() => setFailedSrc(url)}
        />
      ) : (
        <div
          className={`flex h-full w-full items-center justify-center font-black text-white ${initialsClassName}`}
          aria-label={`${name || "Founder"} (initials)`}
          role="img"
        >
          {initials}
        </div>
      )}
    </div>
  );
}
