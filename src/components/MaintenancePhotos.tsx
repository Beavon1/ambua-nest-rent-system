"use client";

import React, { useState } from "react";
import { Camera, X } from "lucide-react";

interface MaintenancePhotosProps {
  /** Portal token — the credential for the scoped photo endpoint. */
  token: string;
  ticketId: string;
  photoIds: string[];
}

/**
 * Generic full-screen lightbox for an already-authorized image source
 * (data URL from a session-scoped payload, or a scoped endpoint URL).
 * Used by the Agency Console / session portals where photos arrive inline.
 */
export function PhotoLightbox({
  src,
  alt,
  onClose,
}: {
  src: string;
  alt: string;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      onClick={onClose}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
        aria-label="Close photo"
      >
        <X className="h-5 w-5" />
      </button>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        className="max-h-[85vh] max-w-full rounded-2xl object-contain shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      />
    </div>
  );
}

/**
 * Clickable maintenance-photo thumbnails with a lightbox modal.
 *
 * The bytes come from the token-scoped endpoint
 * (`/api/portal/[token]/maintenance-photos/[ticket]/[photo]`) — never from a
 * public/static path — so a thumbnail only renders for a viewer whose token
 * is scoped to that ticket.
 */
export function MaintenancePhotos({ token, ticketId, photoIds }: MaintenancePhotosProps) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  if (!photoIds.length) return null;

  const srcFor = (photoId: string) =>
    `/api/portal/${encodeURIComponent(token)}/maintenance-photos/${encodeURIComponent(ticketId)}/${encodeURIComponent(photoId)}`;

  return (
    <>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {photoIds.map((photoId, index) => (
          <button
            key={photoId}
            type="button"
            onClick={() => setOpenIndex(index)}
            className="group relative h-12 w-12 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-600"
            aria-label={`View photo ${index + 1}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={srcFor(photoId)}
              alt={`Broken-item photo ${index + 1}`}
              className="h-full w-full object-cover transition group-hover:scale-105"
              loading="lazy"
            />
          </button>
        ))}
        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500">
          <Camera className="h-3 w-3" />
          {photoIds.length} photo{photoIds.length === 1 ? "" : "s"}
        </span>
      </div>

      {openIndex !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Maintenance photo"
          onClick={() => setOpenIndex(null)}
        >
          <button
            type="button"
            onClick={() => setOpenIndex(null)}
            className="absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20"
            aria-label="Close photo"
          >
            <X className="h-5 w-5" />
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={srcFor(photoIds[openIndex])}
            alt={`Broken-item photo ${openIndex + 1}`}
            className="max-h-[85vh] max-w-full rounded-2xl object-contain shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          />
          {photoIds.length > 1 && (
            <p className="absolute bottom-5 left-0 right-0 text-center text-xs font-semibold text-white/80">
              {openIndex + 1} of {photoIds.length} — tap anywhere to close
            </p>
          )}
        </div>
      )}
    </>
  );
}
