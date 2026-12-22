import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { unwatchedJobs } from "@/lib/ops/job-health/jobs";
import { loadJobHealthReport } from "@/lib/ops/job-health/report";
import vercel from "@/vercel.json";
import { JobHealthView } from "./job-health-view";

export const dynamic = "force-dynamic";

export default async function JobHealthPage() {
  await requirePlatformAdmin();
  const report = await loadJobHealthReport();
  return <JobHealthView report={report} unwatched={unwatchedJobs(vercel.crons)} />;
}
