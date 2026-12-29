import type { ReactNode } from "react";
import Link from "next/link";
import { buildIcs } from "@/lib/booking/ical";
import type { PortalUpcomingAppointment } from "@/lib/portal/queries";
import { formatPortalCopy, type PortalPresentation } from "@/lib/portal/presentation";
import { AppointmentReadFailure } from "./AppointmentReadFailure";
import styles from "./portal-home.module.css";
import { PortalIcon, type PortalIconName } from "./portal-icons";

type WelcomeProps = {
  presentation: PortalPresentation;
  studioName: string;
  firstName: string;
};

export type OverviewProps = WelcomeProps & {
  timezone: string;
  upcoming: PortalUpcomingAppointment[] | null;
  formsDue: number;
  repeatService?: { name: string; default_duration_minutes: number };
  intakeStatus?: "unavailable" | "outstanding" | "complete";
  paymentSummary?: string;
  unreadCount: number;
  hasTasks: boolean;
  hasCardTask?: boolean;
  hasPayment: boolean;
  canBook: boolean | null;
  visitBookingHref?: string | null;
  hasCare: boolean;
  signedFormsCount: number | null;
  preview?: boolean;
};

function studioCopy(props: WelcomeProps, text: string) {
  return formatPortalCopy(text, {
    clientName: props.firstName,
    studioName: props.studioName,
    ownerName: props.presentation.ownerName,
  });
}

export function PortalGreeting(props: WelcomeProps) {
  return (
    <div className={styles.intro}>
      <span className={styles.eyebrow}>Your client portal</span>
      <h1>{studioCopy(props, props.presentation.welcomeHeading)}</h1>
      {props.presentation.welcomeMessage && <p>{studioCopy(props, props.presentation.welcomeMessage)}</p>}
    </div>
  );
}

function PortalAction({ href, preview, children, prominent }: {
  href: string;
  preview?: boolean;
  children: ReactNode;
  prominent?: boolean;
}) {
  const className = prominent ? styles.primaryLink : styles.actionLink;
  if (preview) return <span className={className}>{children}</span>;
  return <a data-portal-nav={href.startsWith("/portal?") ? true : undefined} href={href} className={className}>{children}<span aria-hidden="true"> →</span></a>;
}

function TaskRow({ task, icon, title, detail, action }: { task: string; icon: PortalIconName; title: string; detail: string; action: ReactNode }) {
  return (
    <div className={styles.taskRow} data-task={task}>
      <span className={styles.taskIcon}><PortalIcon name={icon} /></span>
      <div className={styles.taskText}><h3>{title}</h3><p>{detail}</p></div>
      {action}
    </div>
  );
}

function VisitTime({ startsAt, date, time }: {
  startsAt: string;
  date: Intl.DateTimeFormat;
  time: Intl.DateTimeFormat;
}) {
  const start = new Date(startsAt);
  return <time dateTime={startsAt}>{date.format(start)} · {time.format(start)}</time>;
}

function CalendarDownload({ appointment, studioName }: { appointment: PortalUpcomingAppointment; studioName: string }) {
  const calendar = buildIcs({
    uid: appointment.id,
    start: new Date(appointment.startsAt),
    end: new Date(appointment.endsAt),
    summary: `Appointment at ${studioName}`,
  });
  return <a className={styles.actionLink} download="appointment.ics" href={`data:text/calendar;charset=utf-8,${encodeURIComponent(calendar)}`}>+ Add to calendar</a>;
}

export function PortalAppointments({ upcoming, studioName, timezone, title, description, preview }: {
  upcoming: PortalUpcomingAppointment[] | null;
  studioName: string;
  timezone: string;
  title: string;
  description?: string;
  preview?: boolean;
}) {
  const next = upcoming?.[0];
  const formatters = next && {
    date: new Intl.DateTimeFormat("en", { dateStyle: "full", timeZone: timezone }),
    time: new Intl.DateTimeFormat("en", {
      hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone: timezone,
    }),
  };
  return (
    <section className={styles.appointments} aria-label={title}>
      <div className={styles.cardHead}>
        <h2>{title}</h2>
        {next && <span className={styles.badge} data-tone="booked">Booked</span>}
      </div>
      {description && <p className={styles.cardNote}>{description}</p>}
      {upcoming === null ? (
        <div className={styles.cardBody}><AppointmentReadFailure /></div>
      ) : !next || !formatters ? (
        <div className={styles.cardBody}><p>No upcoming appointments</p></div>
      ) : (
        <>
          <div className={styles.visit} data-portal-appointment-id={next.id}>
            <div className={styles.dateSlip} aria-hidden="true">
              <span>{new Intl.DateTimeFormat("en", { month: "short", timeZone: timezone }).format(new Date(next.startsAt))}</span>
              <strong>{new Intl.DateTimeFormat("en", { day: "numeric", timeZone: timezone }).format(new Date(next.startsAt))}</strong>
            </div>
            <div>
              <h3>{next.serviceName}</h3>
              <p><VisitTime startsAt={next.startsAt} {...formatters} /></p>
              <p>{next.durationMinutes} min · {studioName}</p>
            </div>
          </div>
          {!preview && (
            <div className={styles.cardFoot}>
              {next.manageToken && <Link prefetch={false} className={styles.actionLink} href={`/manage/${next.manageToken}`}>Manage appointment →</Link>}
              <CalendarDownload appointment={next} studioName={studioName} />
            </div>
          )}
          {upcoming.length > 1 && (
            <details className={styles.later}>
              <summary>{upcoming.length - 1} more upcoming {upcoming.length === 2 ? "appointment" : "appointments"}</summary>
              <ul>{upcoming.slice(1).map(appointment => (
                <li key={appointment.id} data-portal-appointment-id={appointment.id}>
                  <div><strong>{appointment.serviceName}</strong><p><VisitTime startsAt={appointment.startsAt} {...formatters} /> · {appointment.durationMinutes} min</p></div>
                  {!preview && <CalendarDownload appointment={appointment} studioName={studioName} />}
                  {appointment.manageToken && !preview && <Link prefetch={false} className={styles.actionLink} href={`/manage/${appointment.manageToken}`}>Manage</Link>}
                </li>
              ))}</ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

export function PortalOverview(props: OverviewProps) {
  const { presentation, formsDue, unreadCount, hasTasks, signedFormsCount, preview } = props;
  const featured = formsDue > 0 || props.intakeStatus === "outstanding" ? "tasks" : "appointments";
  const sections = presentation.sections.filter(section => section.visible);
  const first = sections.find(section => section.id === featured);
  const ordered = first ? [first, ...sections.filter(section => section !== first)] : sections;
  if (ordered[0]?.id === "appointments" && ordered[1]?.id === "tasks" && ordered[2]?.id === "booking") {
    [ordered[1], ordered[2]] = [ordered[2], ordered[1]];
  }
  const shortcuts: { id: string; href: string; title: string; detail: string; icon: PortalIconName }[] = [];
  return (
    <div className={styles.grid}>
      {ordered.map(section => {
        const { id } = section;
        const title = studioCopy(props, section.title);
        const description = studioCopy(props, section.description);
        if (id === "appointments") {
          return <PortalAppointments key={id} {...props} title={title} description={description} />;
        }
        if (id === "booking") {
          if (props.canBook === false) return null;
          return (
            <section key={id} className={styles.bookCard}>
              <h2>{title}</h2>
              {props.repeatService && <div>
                <strong className={styles.service}>{props.repeatService.name}</strong>
                <p>{props.repeatService.default_duration_minutes} min · Your last service</p>
              </div>}
              <p>{description || (props.canBook === null ? "Booking availability couldn’t load." : "Choose a service and see available times.")}</p>
              <PortalAction href={props.visitBookingHref ?? "/portal?view=booking"} preview={preview} prominent>{props.canBook === null ? "View booking" : props.repeatService ? "Book again" : "Find a time"}</PortalAction>
            </section>
          );
        }
        if (id === "tasks") {
          if (!hasTasks && !props.intakeStatus) return null;
          const formsUnavailable = signedFormsCount === null;
          const actionNeeded = formsDue > 0 || props.intakeStatus === "outstanding" || props.hasCardTask || unreadCount > 0;
          const settled = !actionNeeded && props.intakeStatus === "complete" && !formsUnavailable;
          const reviewForms = !formsUnavailable && formsDue > 0;
          const formsDetail = formsUnavailable
            ? "We couldn’t check your treatment forms."
            : reviewForms
              ? `${formsDue} ${formsDue === 1 ? "form" : "forms"} to complete`
              : `${signedFormsCount} completed ${signedFormsCount === 1 ? "form" : "forms"}`;
          return (
            <section key={id} className={styles.taskCard}>
              <div className={styles.taskHead}>
                <h2>{title}</h2>
                {(actionNeeded || settled) && <span className={actionNeeded ? styles.tagAmber : styles.tagGreen}>{actionNeeded ? "Action needed" : "Up to date"}</span>}
              </div>
              {description && <p>{description}</p>}
              {props.intakeStatus && <TaskRow task="intake" icon="file" title="Health intake"
                detail={props.intakeStatus === "complete" ? "Your information is on file." : props.intakeStatus === "outstanding" ? "Complete your history before your visit." : "We couldn’t check your intake."}
                action={<PortalAction href="/portal?view=records" preview={preview}>{props.intakeStatus === "outstanding" ? "Complete" : "View"}</PortalAction>} />}
              <TaskRow task="forms" icon="shield" title="Treatment forms" detail={formsDetail}
                action={<PortalAction href={reviewForms || formsUnavailable ? "/portal?view=records#portal-tasks" : "/portal?view=records"} preview={preview}>{reviewForms ? "Review forms" : "View forms"}</PortalAction>} />
              {props.hasCardTask && <TaskRow task="card" icon="card" title="Payment setup"
                detail="Review what the studio needs before your visit."
                action={<PortalAction href="/portal?view=records#portal-tasks" preview={preview}>Review payment setup</PortalAction>} />}
              {unreadCount > 0 && <TaskRow task="messages" icon="message" title="Messages"
                detail={`${unreadCount} unread ${unreadCount === 1 ? "message" : "messages"}`}
                action={<PortalAction href="/portal?view=records#portal-tasks" preview={preview}>View</PortalAction>} />}
            </section>
          );
        }
        if ((id === "care" && !props.hasCare) || (id === "payment" && !props.hasPayment)) return null;
        const href = id === "care" ? "/portal?view=care" : id === "payment" ? "/portal?view=payments" : "/portal?view=records";
        const detail = id === "records" && signedFormsCount !== null ? `${signedFormsCount} completed ${signedFormsCount === 1 ? "form" : "forms"}` : id === "payment" ? props.paymentSummary : "";
        shortcuts.push({ id, href, title, detail: description || detail || "", icon: id === "care" ? "heart" : id === "payment" ? "card" : "file" });
        return null;
      })}
      {(shortcuts.length > 0 || !preview) && <div className={styles.quickGrid} data-testid="portal-shortcuts">
        {[...shortcuts, ...(preview ? [] : [
          { id: "notifications", href: "/portal?view=notifications", title: "Reminders", detail: "Choose how we contact you", icon: "bell" as const },
          { id: "profile", href: "/portal?view=profile", title: "Your profile", detail: "Address and emergency contact", icon: "user" as const },
        ])].map((item) => {
          const content = <><PortalIcon name={item.icon} /><strong>{item.title}</strong>{item.detail && <small>{item.detail}</small>}</>;
          return preview ? <div key={item.id} className={styles.resource}>{content}</div> : <a key={item.id} className={styles.resource} href={item.href} data-portal-nav>{content}</a>;
        })}
      </div>}
    </div>
  );
}
