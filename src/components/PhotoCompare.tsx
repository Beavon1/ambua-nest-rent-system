import { formatShortDate } from "@/lib/format";

const PHASES = [
  { id: "move_in", label: "Move-in" },
  { id: "move_out", label: "Move-out" },
];

export interface ComparePhoto {
  id: string;
  phase: string;
  areaLabel: string;
  conditionStatus: string;
  notes: string;
  uploadedByName: string;
  capturedAt: string;
  url: string;
}

/** Move-in and move-out photos of the same area, next to each other. */
export function PhotoCompare({ photos }: { photos: ComparePhoto[] }) {
  if (photos.length === 0) {
    return <p className="mt-2 text-sm text-slate-600">No photos on this tenancy yet.</p>;
  }
  const areas = [...new Set(photos.map((photo) => photo.areaLabel))];
  return (
    <div className="mt-3 space-y-4">
      {areas.map((area) => (
        <div key={area}>
          <p className="mb-1.5 text-sm font-semibold text-slate-800">{area}</p>
          <div className="grid grid-cols-2 gap-3">
            {PHASES.map((phase) => {
              const shown = photos.filter((photo) => photo.areaLabel === area && photo.phase === phase.id);
              return (
                <div key={phase.id} className="space-y-2 rounded-xl bg-group p-2">
                  <p className="text-xs font-semibold text-slate-600">{phase.label}</p>
                  {shown.length === 0 ? (
                    <p className="py-6 text-center text-xs text-slate-600">No photo</p>
                  ) : (
                    shown.map((photo) => (
                      <figure key={photo.id}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={photo.url}
                          alt={`${area}, ${phase.label.toLowerCase()}`}
                          loading="lazy"
                          className="max-h-72 w-full rounded-lg bg-white object-contain"
                        />
                        <figcaption className="mt-1 text-xs text-slate-600">
                          <span
                            className={
                              photo.conditionStatus === "damage" || photo.conditionStatus === "missing"
                                ? "font-semibold text-rose-700 capitalize"
                                : "capitalize"
                            }
                          >
                            {photo.conditionStatus}
                          </span>
                          {photo.notes ? `. ${photo.notes}` : ""} · {photo.uploadedByName},{" "}
                          {formatShortDate(photo.capturedAt)}
                        </figcaption>
                      </figure>
                    ))
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
