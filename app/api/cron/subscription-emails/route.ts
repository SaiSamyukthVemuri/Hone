import { getRequiredAppOrigin } from "@/lib/app-origin";
import { isAuthorizedCronRequest } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { billingRuntimeEnabled } from "@/lib/subscriptions/plans";
import { noticeReceiver, sendDueNotices } from "@/lib/subscriptions/send-notices";
import { drainPaidSignupAlertWith } from "@/lib/subscriptions/paid-studio-alert-server";
import { drainStudioWelcomes, studioWelcomeDeps } from "@/lib/email/send-studio-welcome";
import { drainStudioMessages, studioMailDeps } from "@/lib/email/send-studio-invitation";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!isAuthorizedCronRequest(req)) return new Response(null, { status: 401 });
  let welcomes = 0;
  try {
    welcomes = await drainStudioWelcomes(studioWelcomeDeps(createAdminClient(), getRequiredAppOrigin()));
  } catch {
  }
  try {
    await drainStudioMessages(studioMailDeps(createAdminClient(), getRequiredAppOrigin()));
  } catch {
  }
  if (!billingRuntimeEnabled(process.env)) return Response.json({ enabled: false, welcomes });
  let alerts = 0;
  try {
    const drain = drainPaidSignupAlertWith(createAdminClient());
    for (let count = 0; count < 10; count++) {
      const result = await drain(null);
      if (result === "none") break;
      if (result === "settled") alerts++;
    }
  } catch {
  }
  const to = noticeReceiver(process.env);
  if (!to) return Response.json({ enabled: false, alerts, welcomes });
  const { accepted, failures } = await sendDueNotices(to, 20);
  return Response.json(
    { accepted, failures, alerts, welcomes },
    { status: failures ? 503 : 200 },
  );
}
