import { createAdminClient } from "@/lib/supabase/admin-server";
import { loadReminderChoices } from "@/lib/portal/reminder-preferences";
import { getReminderOptions } from "@/lib/portal/reminder-options";
import { PortalNotificationsForm } from "./PortalNotificationsForm";
import styles from "./portal-home.module.css";

export async function PortalNotifications({ studioId, clientId }: { studioId: string; clientId: string }) {
  const admin = createAdminClient();
  const [choices, options] = await Promise.all([
    loadReminderChoices(admin, studioId, clientId),
    getReminderOptions(admin, studioId, clientId).catch(() => null),
  ]);
  if (!choices || !options) {
    return <p className={styles.paper} role="alert">We couldn’t load your reminders. Please reload the page or contact your studio.</p>;
  }
  return <PortalNotificationsForm clientId={clientId} choices={choices} {...options} />;
}
