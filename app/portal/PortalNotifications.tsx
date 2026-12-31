import { createAdminClient } from "@/lib/supabase/admin-server";
import { loadReminderChoiceState } from "@/lib/portal/reminder-preferences";
import { getReminderOptions } from "@/lib/portal/reminder-options";
import type { PortalSession } from "@/lib/portal/session";
import { PortalSmsRenewal } from "./PortalSmsRenewal";
import { PortalNotificationsForm } from "./PortalNotificationsForm";
import styles from "./portal-home.module.css";

// Security: Only a full portal session can offer renewal.
type NotificationProps = { session: PortalSession } | { studioId: string; clientId: string };

export async function PortalNotifications(props: NotificationProps) {
  const session = "session" in props ? props.session : undefined;
  const { studioId, clientId } = "session" in props ? props.session : props;
  const admin = createAdminClient();
  const [state, options] = await Promise.all([
    loadReminderChoiceState(admin, studioId, clientId),
    getReminderOptions(admin, studioId, clientId, session).catch(() => null),
  ]);
  if (state?.kind === "not_installed") {
    return <p className={styles.paper}>Reminder choices aren’t available yet. Your studio’s reminders continue as usual.</p>;
  }
  if (!state || !options) {
    return <p className={styles.paper} role="alert">We couldn’t load your reminders. Please reload the page or contact your studio.</p>;
  }
  const { renewal, offered, smsNotice } = options;
  return (
    <PortalNotificationsForm
      clientId={clientId}
      choices={state.choices}
      offered={offered}
      smsNotice={smsNotice}
      renewal={session && renewal && <PortalSmsRenewal key={renewal.proof} offer={renewal} />}
    />
  );
}
