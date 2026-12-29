import { loadAheadCover, type AheadStudio, type AheadViewer } from "@/lib/finance/booked-ahead-view";

import { ProjectedRevenue } from "./projected-revenue";

export async function ProjectedRevenueRow({ studio, viewer }: { studio: AheadStudio; viewer: AheadViewer }) {
  if (viewer.role !== "owner") return null;
  return <ProjectedRevenue studioId={studio.id} cover={await loadAheadCover(studio, viewer)} />;
}
