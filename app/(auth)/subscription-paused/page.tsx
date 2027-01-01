import { listActiveStudioMemberships } from "@/lib/supabase/queries";
import Link from "next/link";
import { EndIdentityForm } from "@/components/end-identity-form";
import { signOutFromGate } from "../no-access/actions";

export default async function SubscriptionPausedPage({ searchParams }: { searchParams: Promise<{ desk?: string }> }) {
  const { desk } = await searchParams;
  const memberships = await listActiveStudioMemberships();
  return <main className="mx-auto max-w-md space-y-4 px-5 py-16">
    <h1 className="text-xl font-semibold">New bookings and chart entries are paused</h1>
    <p>Your studio owner canceled the Hone subscription. Your studio can still view its records. Contact your owner about restarting it.</p>
    {desk === "choose" && <Link className="underline" href="/desk/choose">Choose another front desk</Link>}
    {desk && memberships.length === 1 && <Link className="underline" href="/dashboard">Open practitioner workspace</Link>}
    {memberships.length > 1 && <Link className="underline" href="/no-access?reason=multiple-studios">Choose another studio</Link>}
    <EndIdentityForm action={signOutFromGate}><button className="underline">Sign out</button></EndIdentityForm>
  </main>;
}
