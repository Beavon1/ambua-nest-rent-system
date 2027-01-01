import type { ReactNode } from "react";
import { PortalAiAssistant } from "@/components/PortalAiAssistant";

/** Dark, full-bleed shell for the video feed (no console chrome). */
export default function HousesLayout({ children }: { children: ReactNode }) {
  return (
    <div className="bg-black">
      {children}
      {/*
        House-hunter-only Ambua Nest Desk widget for the public listings feed.
        The root-layout instance hides itself on /houses so there is exactly one
        launcher/drawer, scoped to available units, viewing fees and bookings.
      */}
      <PortalAiAssistant publicFeed />
    </div>
  );
}
