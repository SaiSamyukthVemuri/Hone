import type { ReactElement } from "react";
import { StudioClockProvider } from "@/components/studio-clock";
import { studioClockTable } from "@/lib/booking/studio-clock-table";

/** What the signed-in layout puts around a page. */
export function inStudio(timeZone: string, page: ReactElement): ReactElement {
  return <StudioClockProvider clock={studioClockTable(timeZone)}>{page}</StudioClockProvider>;
}
