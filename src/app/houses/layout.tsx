import type { ReactNode } from "react";

/** Dark, full-bleed shell for the video feed (no console chrome). */
export default function HousesLayout({ children }: { children: ReactNode }) {
  return <div className="bg-black">{children}</div>;
}
