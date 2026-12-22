"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { quickBlockScopeFor, type BlockScopeNames } from "@/lib/calendar/block-scope";
import { DrawerLayer } from "./DrawerLayer";
import { QuickBlockDrawer, type QuickBlockDraft } from "./QuickBlockDrawer";

export function CalendarBlockTime({ showTrigger = true, date, studioTimezone, blockScopeNames, isOwner, currentPractitionerId, currentPractitionerName }: {
  showTrigger?: boolean; date: string; studioTimezone: string; blockScopeNames: BlockScopeNames | undefined; isOwner: boolean;
  currentPractitionerId: string; currentPractitionerName: string;
}) {
  const [draft, setDraft] = useState<QuickBlockDraft | null>(null);
  return <>
    {showTrigger && (
      <Button type="button" size="sm" variant="secondary"
        onClick={() => setDraft({ localDate: date, startLocal: "12:00", endLocal: "12:30" })}>
        Block time
      </Button>
    )}
    <DrawerLayer open={draft !== null}><QuickBlockDrawer open={draft !== null} draft={draft}
      studioTimezone={studioTimezone} onClose={() => setDraft(null)}
      scope={quickBlockScopeFor({ names: blockScopeNames, isOwner, currentPractitionerId, currentPractitionerName })} /></DrawerLayer>
  </>;
}
