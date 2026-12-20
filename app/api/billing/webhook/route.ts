import { createAdminClient } from "@/lib/supabase/admin-server";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { acceptBillingInvoice } from "@/lib/subscriptions/paid-signup";
import { alertAfterBillingApply } from "@/lib/subscriptions/paid-studio-alert";
import { drainPaidSignupAlertWith } from "@/lib/subscriptions/paid-studio-alert-server";
import { isSelfServeCheckoutEnabled } from "@/lib/subscriptions/plans";
import { drainStudioWelcomes, studioWelcomeDeps } from "@/lib/email/send-studio-welcome";
import { getRequiredAppOrigin } from "@/lib/app-origin";

export const dynamic = "force-dynamic";

type ScheduleCommand = {
  p_subscription: string; p_customer: string; p_attempt: string; p_user: string; p_cancel_at: string | null;
};

const sameInstant = (a: string | null, b: string | null) =>
  a === null || b === null ? a === b : Date.parse(a) === Date.parse(b);

// Constraint: an in-app cancel echo is timed in whole seconds, so 0430 refuses it as older.
async function alreadyHoldsSchedule(admin: ReturnType<typeof createAdminClient>, command: ScheduleCommand): Promise<boolean> {
  const { data, error } = await admin
    .from("hone_signup_attempts")
    .select("cancel_at, canceled_at")
    .eq("id", command.p_attempt)
    .eq("user_id", command.p_user)
    .eq("subscription_id", command.p_subscription)
    .eq("customer_id", command.p_customer)
    .eq("state", "paid")
    .maybeSingle();
  if (error || !data || data.canceled_at !== null) return false;
  return sameInstant(data.cancel_at, command.p_cancel_at);
}

export async function POST(request: Request): Promise<Response> {
  if (!isSelfServeCheckoutEnabled(process.env))
    return new Response(null, { status: 404 });
  if (!process.env.HONE_BILLING_WEBHOOK_SECRET)
    return new Response(null, { status: 503 });
  const signature = request.headers.get("stripe-signature");
  if (!signature) return new Response(null, { status: 400 });
  try {
    const status = await acceptBillingInvoice(
      await request.text(),
      signature,
      createBillingStripeClient(process.env),
      process.env,
      async (command) => {
        const admin = createAdminClient();
        const { data, error } = await (command.p_restart
          ? admin.rpc("apply_hone_restart_invoice", command)
          : admin.rpc("apply_hone_billing_invoice", command));
        if (error) throw new Error("billing_store_unavailable");
        await alertAfterBillingApply(command, data, (attempt) => drainPaidSignupAlertWith(admin)(attempt));
        if (command.p_kind === "initial_paid" && !command.p_restart && data === "provisioned") {
          try {
            await drainStudioWelcomes(studioWelcomeDeps(admin, getRequiredAppOrigin()), 3);
          } catch {
          }
        }
        return data;
      },
      async (command) => {
        const { data, error } = await createAdminClient().rpc("record_hone_subscription_canceled", command);
        if (error) throw new Error("billing_store_unavailable");
        return data === true;
      },
      async (command) => {
        const admin = createAdminClient();
        const { data, error } = await admin.rpc("record_hone_cancel_schedule", command);
        if (error) throw new Error("billing_store_unavailable");
        return data === true || (await alreadyHoldsSchedule(admin, command));
      },
    );
    return new Response(null, { status });
  } catch {
    return new Response(null, { status: 503 });
  }
}
