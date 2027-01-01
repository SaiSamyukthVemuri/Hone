import { createAdminClient } from "@/lib/supabase/admin-server";
import { loadReminderChoiceState } from "@/lib/portal/reminder-preferences";
import { getReminderOptions } from "@/lib/portal/reminder-options";
import type { PortalSession } from "@/lib/portal/session";
import { readAppointmentChangePanel } from "@/lib/sms/appointment-change-portal";
import { PortalAppointmentChanges } from "./PortalAppointmentChanges";
import { PortalSmsRenewal } from "./PortalSmsRenewal";
import { PortalNotificationsForm } from "./PortalNotificationsForm";
import styles from "./portal-home.module.css";

// Security: Only a full portal session can offer renewal.
type NotificationProps = { session: PortalSession } | { studioId: string; clientId: string };

export async function PortalNotifications(props: NotificationProps) {
  const session = "session" in props ? props.session : undefined;
  const { studioId, clientId } = "session" in props ? props.session : props;
  const admin = createAdminClient();
  const [state, options, panel] = await Promise.all([
    loadReminderChoiceState(admin, studioId, clientId).catch(() => null),
    getReminderOptions(admin, studioId, clientId, session).catch(() => null),
    session ? readAppointmentChangePanel(admin, session).catch(() => null) : null,
  ]);
  const changes = panel && <PortalAppointmentChanges
    key={(panel.optIn?.offer.revision ?? "") + (panel.withdrawal ?? "")} panel={panel} />;
  if (state?.kind === "not_installed") {
    return <><p className={styles.paper}>Reminder choices aren’t available yet. Your studio’s reminders continue as usual.</p>{changes}</>;
  }
  if (!state || !options) {
    return <><p className={styles.paper} role="alert">We couldn’t load your reminders. Please reload the page or contact your studio.</p>{changes}</>;
  }
  const { renewal, offered, smsNotice } = options;
  const withdrawOnly = options.restricted
    ? [...new Set([...state.savedSms, ...options.signedIntervals])].filter(key => state.choices[key] && (!offered[key] || !!smsNotice))
    : [];
  return (
    <PortalNotificationsForm
      key={clientId}
      clientId={clientId}
      choices={state.choices}
      offered={offered}
      smsNotice={smsNotice}
      availabilityNote={options.availabilityNote}
      withdrawOnly={withdrawOnly}
      savedSms={state.savedSms}
      renewal={<>{session && renewal && <PortalSmsRenewal key={renewal.proof} offer={renewal} />}{changes}</>}
    />
  );
}
