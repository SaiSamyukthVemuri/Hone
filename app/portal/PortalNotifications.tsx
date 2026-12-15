import { createAdminClient } from "@/lib/supabase/admin-server";
import { loadReminderChoiceState } from "@/lib/portal/reminder-preferences";
import { getReminderOptions } from "@/lib/portal/reminder-options";
import { PortalNotificationsForm } from "./PortalNotificationsForm";
import styles from "./portal-home.module.css";

export async function PortalNotifications({ studioId, clientId }: { studioId: string; clientId: string }) {
  const admin = createAdminClient();
  const [state, options] = await Promise.all([
    loadReminderChoiceState(admin, studioId, clientId),
    getReminderOptions(admin, studioId, clientId).catch(() => null),
  ]);
  if (state?.kind === "not_installed") {
    return <p className={styles.paper}>Reminder choices aren’t available yet. Your studio’s reminders continue as usual.</p>;
  }
  if (!state || !options) {
    return <p className={styles.paper} role="alert">We couldn’t load your reminders. Please reload the page or contact your studio.</p>;
  }
  return <PortalNotificationsForm clientId={clientId} choices={state.choices} {...options} />;
}
