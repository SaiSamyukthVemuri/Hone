import { randomUUID } from "node:crypto";
import { Suspense } from "react";
import { loadSample } from "@/lib/admin/business/book-reads";
import { loadTextingRecords } from "@/lib/admin/texting-reads";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { listWaitingSharedNumberRequests } from "@/lib/sms/shared-number-requests";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { decisionNotice } from "./notices";
import { TextingRecordsView } from "./texting-records";
import { TextingView } from "./texting-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Texting · Admin", robots: { index: false, follow: false } };

export default async function TextingRequestsPage({ searchParams }: { searchParams: Promise<{ result?: string }> }) {
  await requirePlatformAdmin();
  const notice = decisionNotice((await searchParams).result);
  const [list, sample] = await Promise.all([listWaitingSharedNumberRequests(createAdminClient()), loadSample()]);
  // Constraint: a new key each time; Next hangs when an answered form goes while this section is reused.
  const records = <Suspense key={randomUUID()} fallback={<p role="status" className="mt-8 text-sm text-fg-muted">Reading the state of each studio…</p>}><Records /></Suspense>;
  return <TextingView list={list} notice={notice} sample={sample !== null} records={records} />;
}

const Records = async () => <TextingRecordsView records={await loadTextingRecords()} />;
