import { LEGACY_WAITLIST_ROUTES, WAITLIST_ARCHIVED_PATH, WAITLIST_OVER_INVITE_PATH, WAITLIST_PATH, WAITLIST_RELEASED_PATH, WAITLIST_REPLIES_PATH, WAITLIST_SEARCH_PATH } from "@/lib/waitlist/paths";
import "server-only";

export type NavCategory =
  | "Navigation"
  | "Record Keeping"
  | "Settings"
  | "Legal";

export type NavVisibility = "practitioner" | "owner";

export type NavFeatureFlag = "googleCalendar" | "unpaidBalances";

export type NavEntry = {
  id: string;
  title: string;
  category: NavCategory;
  href: string;
  description: string;
  keywords: readonly string[];
  visibility: NavVisibility;
  requiresFlag?: NavFeatureFlag;
  priority: number;
  defaultShortcut?: true;
};

export type NavSearchContext = {
  isOwner: boolean;
  googleCalendarEnabled: boolean;
  unpaidBalancesEnabled?: boolean;
};

export const NAV_ENTRIES: readonly NavEntry[] = [
  {
    id: "dashboard",
    title: "Dashboard",
    category: "Navigation",
    href: "/dashboard",
    description: "Today's appointments, alerts, and what needs attention",
    keywords: ["home", "today", "overview", "start", "agenda", "practice"],
    visibility: "practitioner",
    priority: 10,
    defaultShortcut: true,
  },
  {
    id: "end-of-day",
    title: "End of day",
    category: "Navigation",
    href: "/dashboard/end-of-day",
    description: "What is left from each visit today, and where to finish it",
    keywords: ["end of day", "close the day", "wrap up", "day checklist", "left to finish"],
    visibility: "practitioner",
    priority: 15,
  },
  {
    id: "clients",
    title: "Clients",
    category: "Navigation",
    href: "/clients",
    description: "Every client in your studio",
    keywords: ["client list", "people", "contacts", "directory", "patients", "customers"],
    visibility: "practitioner",
    priority: 20,
    defaultShortcut: true,
  },
  {
    id: "client-duplicates",
    title: "Possible duplicates",
    category: "Navigation",
    href: "/clients/duplicates",
    description: "Client records that may be the same person",
    keywords: ["possible duplicates", "duplicate clients", "duplicates", "same person", "double record"],
    visibility: "owner",
    priority: 25,
  },
  {
    id: "calendar",
    title: "Calendar",
    category: "Navigation",
    href: "/calendar",
    description: "Your appointment calendar",
    keywords: ["schedule", "appointments", "bookings", "diary", "week", "day"],
    visibility: "practitioner",
    priority: 30,
    defaultShortcut: true,
  },
  {
    id: "records",
    title: "Record Keeping",
    category: "Record Keeping",
    href: "/records",
    description: "Sterile items, disinfectants, and procedure records",
    keywords: ["records", "record keeping", "logbook", "log book", "inspection", "health inspection", "compliance"],
    visibility: "practitioner",
    priority: 40,
    defaultShortcut: true,
  },
  {
    id: "settings",
    title: "Settings",
    category: "Settings",
    href: "/settings",
    description: "Everything you can configure in Hone",
    keywords: ["preferences", "configuration", "options", "setup", "config"],
    visibility: "practitioner",
    priority: 50,
    defaultShortcut: true,
  },
  {
    id: "getting-started",
    title: "Getting Started",
    category: "Navigation",
    href: "/getting-started",
    description: "Setup and readiness checklist for your studio",
    keywords: ["onboarding", "checklist", "help", "tutorial", "start here", "guide", "learn"],
    visibility: "practitioner",
    priority: 60,
    defaultShortcut: true,
  },

  {
    id: "clients-new",
    title: "Add a client",
    category: "Navigation",
    href: "/clients/new",
    description: "Create a new client record",
    keywords: ["new client", "add client", "create client", "register client", "intake new"],
    visibility: "practitioner",
    priority: 70,
  },
  {
    id: "calendar-upcoming",
    title: "Upcoming appointments",
    category: "Navigation",
    href: "/calendar/upcoming",
    description: "The next scheduled appointments across the studio",
    keywords: ["upcoming", "next appointments", "whats next", "coming up", "future bookings"],
    visibility: "practitioner",
    priority: 80,
  },
  {
    id: "notifications",
    title: "Notifications",
    category: "Navigation",
    href: "/notifications",
    description: "Operational alerts, new bookings, cancellations, and reschedules",
    keywords: ["alerts", "bell", "unread", "inbox", "activity", "notification centre", "notification center"],
    visibility: "practitioner",
    priority: 90,
  },
  {
    id: "dashboard-capacity",
    title: "Practice capacity",
    category: "Navigation",
    href: "/dashboard/capacity",
    description: "Who is in active treatment, and who has no treatment booked",
    keywords: [
      "capacity",
      "practice capacity",
      "how booked am i",
      "who hasn't booked",
      "who has not booked",
      "nothing booked",
      "no treatment booked",
      "no future booking",
      "rebook",
      "rebooking",
      "active treatment clients",
      "treatment plans",
      "latent demand",
      "quiet clients",
    ],
    visibility: "owner",
    priority: 95,
  },
  {
    id: "client-follow-up",
    title: "Follow up",
    category: "Navigation",
    href: "/dashboard/capacity?view=follow-up",
    description: "Clients with nothing booked, and why",
    keywords: ["follow up", "client follow up", "overdue clients", "cancelled not rebooked", "clients to rebook"],
    visibility: "owner",
    priority: 96,
  },
  {
    id: "financials-overview",
    title: "Overview",
    category: "Navigation",
    href: "/financials/overview",
    description: "Projected revenue for the coming weeks",
    keywords: ["projected revenue", "next week", "booked ahead", "business overview", "forecast"],
    visibility: "owner",
    priority: 92,
  },
  {
    id: "financials",
    title: "Financials",
    category: "Navigation",
    href: "/financials",
    description: "Service value and payments for the day, week or month",
    keywords: ["financials", "service value", "booked value", "money", "payments", "refunds", "business"],
    visibility: "owner",
    priority: 93,
  },
  {
    id: "financials-statement",
    title: "Statements",
    category: "Navigation",
    href: "/financials/statement",
    description: "Visits and money for one month",
    keywords: ["statements", "monthly statement", "statement", "money statement", "business", "income", "revenue", "payments this month", "month end"],
    visibility: "owner",
    priority: 94,
  },
  {
    id: "financials-outstanding",
    title: "Outstanding balances",
    category: "Navigation",
    href: "/financials/outstanding",
    description: "Clients who owe for finished visits, with Collect",
    keywords: ["outstanding", "outstanding balances", "owed", "owing", "unpaid", "balances", "collect", "debtors", "accounts receivable"],
    visibility: "owner",
    requiresFlag: "unpaidBalances",
    priority: 97,
  },

  {
    id: "records-sterile",
    title: "Sterile Items",
    category: "Record Keeping",
    href: "/records?section=sterile",
    description: "Sterile supply purchases and lot numbers",
    keywords: ["sterile", "sterile items", "supplies", "autoclave", "lot", "lot number", "needles", "probes purchased"],
    visibility: "practitioner",
    priority: 100,
  },
  {
    id: "records-disinfectants",
    title: "Disinfectants",
    category: "Record Keeping",
    href: "/records?section=disinfectants",
    description: "Disinfectant preparation log and replacement alerts",
    keywords: ["disinfectant", "disinfection", "solution", "prepared", "replace", "expiry", "sanitiser", "sanitizer"],
    visibility: "practitioner",
    priority: 110,
  },
  {
    id: "records-procedures",
    title: "Procedure records",
    category: "Record Keeping",
    href: "/records?section=procedures",
    description: "Client Record for Invasive Procedures, generated from charted treatments",
    keywords: ["procedure", "procedures", "invasive", "invasive procedures", "client record", "inspection record", "print record"],
    visibility: "practitioner",
    priority: 120,
  },

  {
    id: "settings-profile",
    title: "Profile",
    category: "Settings",
    href: "/settings/profile",
    description: "Your display name, email, and calendar colour",
    keywords: ["profile", "my account", "account", "personal", "me", "my details"],
    visibility: "practitioner",
    priority: 200,
  },
  {
    id: "settings-sounds",
    title: "Sounds",
    category: "Settings",
    href: "/settings/sounds",
    description: "Choose which sounds Hone plays for you",
    keywords: ["sounds", "sound", "play sounds", "mute sounds", "audio", "volume", "mute", "chime", "notification sound"],
    visibility: "practitioner",
    priority: 206,
  },
  {
    id: "settings-my-availability",
    title: "My availability",
    category: "Settings",
    href: "/settings/my-availability",
    description: "Your own weekly hours, days off and one-off changes",
    keywords: ["my availability", "my hours", "my schedule", "day off", "days off", "time off", "working hours", "when i work"],
    visibility: "practitioner",
    priority: 205,
  },
  {
    id: "settings-calendar-feed",
    title: "Calendar feed",
    category: "Settings",
    href: "/settings/profile#calendar-feed",
    description: "Subscribe to your Hone appointments from Apple Calendar, Google Calendar, or Outlook",
    keywords: ["calendar feed", "feed", "ics", "ical", "subscribe", "apple calendar", "outlook", "export calendar"],
    visibility: "practitioner",
    priority: 210,
  },
  {
    id: "settings-launch",
    title: "Launch",
    category: "Settings",
    href: "/settings/launch",
    description: "Ready-for-booking checklist before your first real client",
    keywords: ["ready for booking checklist", "launch", "go live", "ready", "readiness", "checklist", "before booking", "first booking", "setup checklist"],
    visibility: "owner",
    priority: 220,
  },
  {
    id: "settings-google-calendar-own",
    title: "Google Calendar (your connection)",
    category: "Settings",
    href: "/settings/profile#google-calendar",
    description: "Connect your own Google Calendar to Hone",
    keywords: ["google", "google calendar", "gcal", "calendar sync", "sync", "connect google"],
    visibility: "practitioner",
    requiresFlag: "googleCalendar",
    priority: 435,
  },

  {
    id: "settings-reminders",
    title: "Appointment reminders",
    category: "Settings",
    href: "/settings/studio/email",
    description: "Confirmation messages, 24-hour and 2-hour reminders, and no-show follow-ups",
    keywords: ["reminder", "reminders", "sms", "text message", "texts", "messaging", "email notifications", "notification settings", "confirmation email", "24 hour reminder", "2 hour reminder", "no show follow up", "remind", "send confirmation emails when appointments are booked", "send confirmation emails", "email me when a new booking is created", "notify me of new bookings", "send 24 hour reminders", "send 2 hour reminders", "automatically mark no shows", "auto no show", "send follow up email to no shows", "email clients who miss an appointment", "missed appointment email", "no show follow up email", "show treatment time to clients in emails", "treatment time in emails"],
    visibility: "owner",
    priority: 310,
  },
  {
    id: "settings-client-messages",
    title: "Client messages",
    category: "Settings",
    href: "/settings/messages",
    description: "See every email and text sent to clients, when it is sent, and turn optional ones on or off",
    keywords: ["client messages", "notifications", "notification settings", "reminders", "reminder timing", "required messages", "optional messages", "send test email", "preview email"],
    visibility: "owner",
    priority: 308,
  },
  {
    id: "settings-email-templates",
    title: "Email templates",
    category: "Settings",
    href: "/settings/messages/email-templates",
    description: "Design the emails your clients get: branding, wording and sections",
    keywords: ["email templates", "email design", "email branding", "email wording", "reminder email", "confirmation email", "waitlist email", "invitation email", "intake email", "email logo", "email colours"],
    visibility: "owner",
    priority: 309,
  },
  {
    id: "settings-client-self-service",
    title: "Client self-service",
    category: "Settings",
    href: "/settings/studio/client-self-service",
    description: "Let clients reschedule or cancel from their confirmation link",
    keywords: ["client self service", "self service", "client reschedule", "client cancel", "reschedule link", "cancel link"],
    visibility: "owner",
    priority: 306,
  },
  {
    id: "settings-client-portal",
    title: "Client portal",
    category: "Settings",
    href: "/settings/studio/client-portal",
    description: "Edit the portal your clients see, or switch to the classic portal",
    keywords: ["client portal", "portal wording", "welcome heading", "welcome message", "overview sections", "classic portal", "switch to classic", "publish portal"],
    visibility: "owner",
    priority: 307,
  },
  {
    id: "settings-booking",
    title: "Booking",
    category: "Settings",
    href: "/settings/booking/link",
    description: "Public booking page, timezone, and default appointment length",
    keywords: ["booking", "book online", "online booking", "public page", "booking settings", "booking preferences"],
    visibility: "owner",
    priority: 320,
  },
  {
    id: "settings-new-client-admission",
    title: "New clients",
    category: "Settings",
    href: "/settings/booking/link",
    description:
      "Accept bookings, use a waitlist, or stop taking new clients. Existing clients are unaffected",
    keywords: [
      "new clients",
      "new client",
      "waitlist",
      "wait list",
      "accepting new clients",
      "not accepting",
      "stop taking new clients",
      "pause bookings",
      "close bookings",
      "admission",
    ],
    visibility: "owner",
    priority: 331,
  },
  {
    id: "settings-booking-link",
    title: "Booking link",
    category: "Settings",
    href: "/settings/booking/link",
    description: "The public link clients use to book with you",
    keywords: ["your booking link", "booking link", "book link", "share link", "public link", "public url", "website link", "my link", "launch link"],
    visibility: "owner",
    priority: 330,
  },
  {
    id: "settings-practitioner-choice",
    title: "Let clients choose a practitioner",
    category: "Settings",
    href: "/settings/booking/link",
    description: "Let new clients pick a practitioner or Any available when they book a first visit",
    keywords: ["choose a practitioner", "pick a practitioner", "practitioner choice", "any available", "choose staff", "select practitioner"],
    visibility: "owner",
    priority: 333,
  },
  {
    id: "settings-buffer",
    title: "Time between appointments",
    category: "Settings",
    href: "/settings/booking/window",
    description: "Buffer left between back-to-back appointments",
    keywords: ["buffer", "booking buffer", "gap", "padding", "turnaround", "cleanup time", "time between appointments", "spacing"],
    visibility: "owner",
    priority: 340,
  },
  {
    id: "settings-availability",
    title: "Availability",
    category: "Settings",
    href: "/settings/availability",
    description: "Weekly hours, special hours, repeating breaks, and blocked time",
    keywords: ["availability", "hours", "opening hours", "working hours", "business hours", "schedule", "when i work", "my hours"],
    visibility: "owner",
    priority: 350,
  },
  {
    id: "settings-services",
    title: "Services",
    category: "Settings",
    href: "/settings/services",
    description: "Treatments you offer, with duration, price, and colour",
    keywords: ["services", "service", "treatments", "price", "prices", "pricing", "cost", "duration", "consultation", "menu", "offerings", "service colour", "service color", "calendar colour", "calendar color", "palette", "colour picker", "color picker"],
    visibility: "owner",
    priority: 360,
  },
  {
    id: "settings-machines",
    title: "Machines",
    category: "Settings",
    href: "/settings/machines",
    description: "Choose the machines your studio charts with",
    keywords: ["machines", "machine", "default machine", "turn on a machine", "equipment", "device", "devices", "laser", "model", "unit", "add machine", "my machines"],
    visibility: "owner",
    priority: 365,
  },
  {
    id: "settings-care-shortcuts",
    title: "Care shortcuts",
    category: "Settings",
    href: "/settings/care-shortcuts",
    description: "Care your studio gives often, offered on every chart and recorded only when a practitioner saves it",
    keywords: ["care shortcuts", "care provided", "new shortcut", "add shortcut", "shortcut", "shortcuts", "aftercare product", "post treatment", "hydraplus", "chart shortcut"],
    visibility: "owner",
    priority: 366,
  },
  {
    id: "settings-team",
    title: "Team",
    category: "Settings",
    href: "/settings/team",
    description: "Invite practitioners, manage access, and track pending invitations",
    keywords: ["team", "practitioner", "practitioners", "staff", "invite", "invitation", "users", "colleague", "employee", "access", "members", "add practitioner"],
    visibility: "owner",
    priority: 370,
  },
  {
    id: "settings-consent",
    title: "Consent forms",
    category: "Settings",
    href: "/settings/consent",
    description: "Treatment consent, photo consent, policy acknowledgement, and card-on-file authorization templates",
    keywords: ["consent", "consent form", "consent forms", "photo consent", "photo release", "photos", "treatment consent", "waiver", "signature", "sign", "policy acknowledgement", "template", "templates", "card authorization"],
    visibility: "owner",
    priority: 380,
  },
  {
    id: "settings-postcare",
    title: "Postcare",
    category: "Settings",
    href: "/settings/forms/postcare",
    description: "Aftercare instructions and the postcare message sent after appointments",
    keywords: ["postcare", "post care", "aftercare", "after care", "warning signs", "product recommendations", "review link", "follow up"],
    visibility: "owner",
    priority: 390,
  },
  {
    id: "message-preview",
    title: "Message preview",
    category: "Settings",
    href: "/message-preview",
    description: "Which emails and texts a client gets for one visit, and when",
    keywords: ["message preview", "messages", "what do clients get", "client messages", "reminders", "confirmation", "preview messages", "when do texts go"],
    visibility: "owner",
    priority: 395,
  },
  {
    id: "settings-policies",
    title: "Cancellation and no-show policy",
    category: "Settings",
    href: "/settings/forms/cancellation-policy",
    description: "The policies clients agree to when they book",
    keywords: ["policy", "policies", "cancellation", "cancellation policy", "no show", "no-show policy", "rules", "late", "terms"],
    visibility: "owner",
    priority: 400,
  },
  {
    id: "settings-payments",
    title: "Payments",
    category: "Settings",
    href: "/settings/payments/setup",
    description: "Payment account connection, payment mode, and fee amounts",
    keywords: ["payments", "payment", "pay", "stripe", "stripe connection", "card", "card on file", "card on file readiness", "card authorization", "checkout", "fees", "fee", "fee amounts", "cancellation and no show fee amounts", "late cancellation fee", "cancellation fee", "no show fee", "deposit", "billing", "payout", "invoice"],
    visibility: "owner",
    priority: 410,
  },
  {
    id: "settings-country-currency",
    title: "Country & currency",
    category: "Settings",
    href: "/settings/payments/country",
    description: "Where your studio operates and the currency your clients pay in",
    keywords: ["country", "currency", "country and currency", "payment currency", "client currency", "canada", "united states", "cad", "usd", "canadian dollars", "us dollars"],
    visibility: "owner",
    priority: 413,
  },
  {
    id: "settings-card-on-file",
    title: "Card-on-file readiness",
    category: "Settings",
    href: "/settings/payments/card-on-file",
    description: "Whether this studio can keep a card on file for a booking",
    keywords: ["card on file readiness", "card on file", "card authorization", "keep a card on file"],
    visibility: "owner",
    priority: 411,
  },
  {
    id: "settings-fee-amounts",
    title: "Cancellation & no-show fees",
    category: "Settings",
    href: "/settings/payments/fees",
    description: "Cancellation notice window, same-day rate, no-show rules and on/off settings",
    keywords: ["fee amounts", "cancellation and no show fee amounts", "late cancellation fee", "cancellation fee", "no show fee", "fees", "48 hours", "notice window", "same-day cancellation"],
    visibility: "owner",
    priority: 412,
  },
  {
    id: "settings-sms-sender",
    title: "Text messages",
    category: "Settings",
    href: "/settings/integrations/text-messaging",
    description: "Your sending number, booking confirmations, reminders and waitlist texts",
    keywords: ["text message setup", "sms setup", "sms sender", "sender status", "text messaging status", "toll free verification", "text message number", "shared number", "is texting on", "text message settings", "text confirmation", "text reminders", "sms reminders", "sms confirmation", "send 24 hour text reminders", "send 2 hour text reminders", "waitlist texts"],
    visibility: "owner",
    priority: 421,
  },
  {
    id: "settings-integrations",
    title: "Integrations",
    category: "Settings",
    href: "/settings/integrations",
    description: "Connect your studio to outside services",
    keywords: ["integrations", "integration", "connect", "apps", "third party", "external"],
    visibility: "owner",
    priority: 420,
  },
  {
    id: "settings-google-calendar",
    title: "Google Calendar",
    category: "Settings",
    href: "/settings/integrations/google-calendar",
    description: "Connect your studio to Google Calendar",
    keywords: ["google", "google calendar", "gcal", "calendar sync", "sync calendar", "sync", "connect google"],
    visibility: "owner",
    priority: 430,
  },
  {
    id: "settings-tracking",
    title: "Marketing & analytics",
    category: "Settings",
    href: "/settings/integrations/marketing",
    description: "Connect your own marketing and analytics providers",
    keywords: ["marketing", "analytics", "tracking", "provider", "pixel", "meta", "facebook", "ads", "advertising", "conversions", "measurement"],
    visibility: "owner",
    priority: 440,
  },
  {
    id: "settings-import",
    title: "Import clients and history",
    category: "Settings",
    href: "/settings/import",
    description: "Operator-assisted: Hone brings your existing records over for you",
    keywords: ["quick import", "import", "csv", "spreadsheet", "migrate", "migration", "upload clients", "bring data", "transfer", "operator assisted", "assisted import", "migration help", "help importing", "move my clients"],
    visibility: "owner",
    priority: 450,
  },
  {
    id: "settings-data",
    title: "Data",
    category: "Settings",
    href: "/settings/data",
    description: "Export a portable copy of your studio records",
    keywords: ["data", "my data", "your data", "portable", "privacy"],
    visibility: "owner",
    priority: 460,
  },
  {
    id: "settings-support-access",
    title: "Support access",
    category: "Settings",
    href: "/settings/support-access",
    description: "Allow, refuse or stop Hone support looking at your studio",
    keywords: ["support access", "hone support", "help", "allow support", "stop support", "who looked"],
    visibility: "owner",
    priority: 465,
  },

  {
    id: "settings-your-name",
    title: "Your name",
    category: "Settings",
    href: "/settings/profile",
    description: "The display name your team and session logs see",
    keywords: ["your name", "my name", "display name", "rename me", "change my name", "practitioner name"],
    visibility: "practitioner",
    priority: 202,
  },
  {
    id: "settings-calendar-color",
    title: "Calendar color",
    category: "Settings",
    href: "/settings/profile#calendar-color",
    description: "The colour your appointments appear in on the calendar",
    keywords: ["calendar color", "calendar colour", "my color", "my colour", "appointment color", "appointment colour", "colour", "color"],
    visibility: "practitioner",
    priority: 204,
  },

  {
    id: "settings-studio-name",
    title: "Studio name",
    category: "Settings",
    href: "/settings/studio/details",
    description: "The studio name clients and your team see",
    keywords: ["studio name", "business name", "rename studio", "change studio name", "practice name", "studio", "my studio", "studio settings", "business"],
    visibility: "owner",
    priority: 301,
  },
  {
    id: "settings-legal-entity",
    title: "Legal entity name",
    category: "Settings",
    href: "/settings/studio/details",
    description: "Your registered business name, if different from the studio name",
    keywords: ["legal entity", "legal entity name", "registered name", "company name", "incorporated", "business entity"],
    visibility: "owner",
    priority: 302,
  },
  {
    id: "settings-visit-charts",
    title: "Charts for each appointment",
    category: "Settings",
    href: "/settings/studio/details",
    description: "One chart for the whole visit, or one for electrolysis and one for laser",
    keywords: ["separate charts", "two charts", "charts per appointment", "chart per treatment", "separate charts for electrolysis and laser", "one chart"],
    visibility: "owner",
    priority: 305,
  },
  {
    id: "settings-birthday-color",
    title: "Birthday reminder color",
    category: "Settings",
    href: "/settings/calendar/display",
    description: "The accent colour used for birthday reminders",
    keywords: ["birthday", "birthday reminder", "birthday color", "birthday colour", "birthdays"],
    visibility: "owner",
    priority: 303,
  },
  {
    id: "settings-time-format",
    title: "Time format",
    category: "Settings",
    href: "/settings/calendar/display",
    description: "Whether times show as 12-hour or 24-hour inside Hone",
    keywords: ["time format", "24 hour", "24 hour clock", "12 hour", "am pm", "military time", "clock"],
    visibility: "owner",
    priority: 304,
  },

  {
    id: "settings-booking-slug",
    title: "Booking URL slug",
    category: "Settings",
    href: "/settings/booking/link",
    description: "The address of your public booking page",
    keywords: ["slug", "booking url", "url", "web address", "link name", "change my url", "custom url", "vanity url"],
    visibility: "owner",
    priority: 332,
  },
  {
    id: "settings-timezone",
    title: "Timezone",
    category: "Settings",
    href: "/settings/booking/window",
    description: "The timezone your studio schedules in",
    keywords: ["timezone", "time zone", "tz", "local time", "region", "utc", "daylight saving"],
    visibility: "owner",
    priority: 334,
  },
  {
    id: "settings-default-duration",
    title: "Default duration (min)",
    category: "Settings",
    href: "/settings/booking/window",
    description: "Default appointment length when none is set by the service",
    keywords: ["default duration", "default length", "appointment length", "default appointment length", "how long", "minutes", "default minutes"],
    visibility: "owner",
    priority: 336,
  },
  {
    id: "settings-booking-horizon",
    title: "Booking horizon",
    category: "Settings",
    href: "/settings/booking/window",
    description: "Choose how far ahead clients can book online",
    keywords: ["booking horizon", "horizon", "booking window", "advance booking", "advance booking window", "how far ahead", "how far ahead can clients book", "how far in advance", "months ahead", "future booking", "online booking horizon", "booking months", "booking range", "how far out", "book ahead", "lead time"],
    visibility: "owner",
    priority: 342,
  },
  {
    id: "settings-booking-intake-policy",
    title: "New-client intake form",
    category: "Settings",
    href: "/settings/booking/window",
    description: "Choose when new clients complete the intake form during online booking",
    keywords: ["new-client intake form", "intake form", "intake", "questionnaire", "health form", "new client form", "before confirmation", "after booking", "booking requirements"],
    visibility: "owner",
    priority: 343,
  },
  {
    id: "settings-public-address",
    title: "Public address",
    category: "Settings",
    href: "/settings/booking/window",
    description: "The address shown on your booking page and in appointment emails",
    keywords: ["public address", "address", "shown on your booking page", "booking page and appointment emails", "address in emails", "address in reminders", "location", "studio address", "where i am", "street address", "directions"],
    visibility: "owner",
    priority: 344,
  },
  {
    id: "settings-booking-intro",
    title: "Booking page intro",
    category: "Settings",
    href: "/settings/booking/window",
    description: "The short description clients read on your booking page",
    keywords: ["booking page intro", "intro", "introduction", "booking description", "description", "blurb", "about", "welcome text"],
    visibility: "owner",
    priority: 346,
  },

  {
    id: "settings-weekly-hours",
    title: "Weekly hours",
    category: "Settings",
    href: "/settings/availability#weekly-hours",
    description: "The hours you work each day of the week",
    keywords: ["weekly hours", "week", "monday", "daily hours", "regular hours", "standard hours", "open"],
    visibility: "owner",
    priority: 351,
  },
  {
    id: "settings-special-hours",
    title: "Special hours",
    category: "Settings",
    href: "/settings/availability#special-hours",
    description: "One-off date overrides to your normal weekly hours",
    keywords: ["special hours", "override", "one off hours", "different hours", "exception", "holiday hours"],
    visibility: "owner",
    priority: 352,
  },
  {
    id: "settings-blocked-time",
    title: "Blocked time",
    category: "Settings",
    href: "/settings/availability#blocked-time",
    description: "Whole days you are unavailable, such as vacation",
    keywords: ["blocked time", "blocked dates", "vacation", "holiday", "day off", "days off", "time off", "away", "closed", "out of office"],
    visibility: "owner",
    priority: 353,
  },
  {
    id: "settings-repeating-breaks",
    title: "Repeating breaks",
    category: "Settings",
    href: "/settings/availability#repeating-breaks",
    description: "A regular daily lunch, dinner, or admin window",
    keywords: ["repeating breaks", "break", "breaks", "lunch", "dinner", "recurring break", "admin time", "daily break"],
    visibility: "owner",
    priority: 354,
  },
  {
    id: "settings-block-time",
    title: "Block time",
    category: "Settings",
    href: "/settings/availability#block-time",
    description: "A single appointment, meeting, or part-day interruption",
    keywords: ["block time", "one off block", "timed block", "meeting", "appointment block", "part day", "busy"],
    visibility: "owner",
    priority: 355,
  },

  {
    id: "settings-service-order",
    title: "Service menu order",
    category: "Settings",
    href: "/settings/services#service-order",
    description: "The order your services appear in when clients book",
    keywords: ["service menu order", "service order", "order", "reorder", "sort services", "rearrange", "move up", "move down"],
    visibility: "owner",
    priority: 361,
  },

  {
    id: "settings-invite-practitioner",
    title: "Invite a practitioner",
    category: "Settings",
    href: "/settings/team#invite-practitioner",
    description: "Send an invitation so a colleague can join your studio",
    keywords: ["invite", "invite a practitioner", "invite a team member", "add practitioner", "add someone", "new practitioner", "invitation", "join", "add staff"],
    visibility: "owner",
    priority: 371,
  },
  {
    id: "settings-practitioners-list",
    title: "Practitioners",
    category: "Settings",
    href: "/settings/team#practitioners",
    description: "Everyone with access to your studio, and their role",
    keywords: ["practitioners", "who has access", "roles", "role", "deactivate", "remove practitioner", "colleagues"],
    visibility: "owner",
    priority: 372,
  },
  {
    id: "settings-pending-invitations",
    title: "Pending invitations",
    category: "Settings",
    href: "/settings/team#pending-invitations",
    description: "Invitations that have been sent but not yet accepted",
    keywords: ["pending invitations", "pending", "invitation", "not accepted", "resend invite", "outstanding invite"],
    visibility: "owner",
    priority: 373,
  },

  {
    id: "settings-aftercare",
    title: "Aftercare instructions",
    category: "Settings",
    href: "/settings/forms/postcare",
    description: "The aftercare text clients receive after an appointment",
    keywords: ["aftercare instructions", "aftercare", "after care", "care instructions", "what to do after", "post treatment"],
    visibility: "owner",
    priority: 392,
  },
  {
    id: "settings-postcare-contact",
    title: "Postcare contact email",
    category: "Settings",
    href: "/settings/forms/postcare",
    description: "The address clients reply to after a postcare message",
    keywords: ["postcare contact email", "postcare email", "reply to", "contact email", "who do they email"],
    visibility: "owner",
    priority: 394,
  },
  {
    id: "settings-intake-preview",
    title: "Intake form preview",
    category: "Settings",
    href: "/settings/forms/intake-preview",
    description: "Step through the health intake form exactly as a client sees it",
    keywords: ["intake form preview", "preview intake", "see the intake", "intake questions", "intake", "intake form", "forms", "health form", "questionnaire", "medical history", "preview form", "fitzpatrick", "what do clients fill in"],
    visibility: "owner",
    priority: 232,
  },

  {
    id: "settings-data-export",
    title: "Export your data",
    category: "Settings",
    href: "/settings/data#export-data",
    description: "Download a portable ZIP of your studio records",
    keywords: ["export", "export your data", "data export", "download", "download my data", "backup", "zip", "take my data", "copy of my data"],
    visibility: "owner",
    priority: 462,
  },
  {
    id: "settings-data-import-csv",
    title: "Import clients from CSV",
    category: "Settings",
    href: "/settings/data#import-csv",
    description: "Bring existing client records in from a spreadsheet",
    keywords: ["import clients from csv", "import clients", "csv import", "spreadsheet import"],
    visibility: "owner",
    priority: 464,
  },
  {
    id: "settings-data-delete",
    title: "Delete all studio data",
    category: "Settings",
    href: "/settings/data#delete-data",
    description: "Permanently remove every client, session, and entry",
    keywords: ["delete all studio data", "delete everything", "delete my data", "wipe", "erase", "start over", "remove all data", "close my account"],
    visibility: "owner",
    priority: 466,
  },

  {
    id: "privacy-policy",
    title: "Privacy Policy",
    category: "Legal",
    href: "/privacy",
    description: "How Hone handles studio and client data",
    keywords: ["privacy", "privacy policy", "data protection", "subprocessors", "hosting", "gdpr", "pipeda"],
    visibility: "practitioner",
    priority: 500,
  },
  {
    id: "terms",
    title: "Terms of Service",
    category: "Legal",
    href: "/terms",
    description: "The agreement covering your use of Hone",
    keywords: ["terms", "terms of service", "tos", "agreement", "legal", "contract"],
    visibility: "practitioner",
    priority: 510,
  },
];

export const NON_SEARCHABLE_ROUTES: ReadonlyArray<{
  route: string;
  reason: string;
}> = [
  {
    route: "/settings/insurance",
    reason: "Owner-only Insurance is shown only to studios in the insurance rollout. Global Search cannot check that rollout, so use the gated Settings navigation.",
  },
  {
    route: "/insurance",
    reason: "Shown only while a studio uses insurance and to the people its owner allows. Global Search cannot check that, so use the dashboard link.",
  },
  {
    route: "/insurance/claims",
    reason: "Owner-only, and shown only while a studio uses insurance. Global Search cannot check that, so use the Insurance page's own links.",
  },
  {
    route: "/insurance/month-end",
    reason: "Owner-only, and shown only while a studio uses insurance. Global Search cannot check that, so use the Insurance page's own links.",
  },
  {
    route: "/insurance/report",
    reason: "Owner-only, and shown only while a studio uses insurance. Global Search cannot check that, so use the Insurance page's own links.",
  },
  {
    route: "/settings/subscription",
    reason: "Subscription appears in Settings for an owner with an eligible software subscription.",
  },
  {
    route: "/settings/payments/taxes",
    reason: "Tax settings are available only to owners in the studio taxes rollout. Global Search cannot check that rollout, so use the gated Payments navigation.",
  },
  {
    route: "/settings/studio/text-messages",
    reason: "An old address: the route only redirects to Text messages, which is registered on its own.",
  },
  {
    route: "/settings/team/commissions",
    reason: "Owner-only Commissions is shown only to studios in the commissions rollout. Global Search cannot check that rollout, so use the gated Settings navigation.",
  },
  {
    route: "/financials/commissions",
    reason: "Owner-only Commissions is shown only to studios in the commissions rollout. Global Search cannot check that rollout, so use the gated Business menu.",
  },
  {
    route: "/financials/commissions/review",
    reason: "Visits that need an answer, reached from the owner-only Commissions page, never searched.",
  },
  {
    route: "/earnings",
    reason: "A practitioner's own commission, shown only while their studio's owner allows it. Global Search cannot check that, so use the gated menu entry.",
  },
  {
    route: "/clients/groups",
    reason: "A removed feature: the route only redirects to the Clients directory, so it is never offered as a destination.",
  },
  {
    route: "/financials/analytics",
    reason: "Owner-only Analytics is reached from the Business menu. Global Search discovery is outside this menu change.",
  },
  {
    route: "/financials/books",
    reason: "Owner-only Books (expenses, profit and loss, accountant export) is reached from the Business menu. Global Search discovery is a separate decision.",
  },
  {
    route: "/financials/analytics/clients",
    reason: "The owner-only Clients tab of Analytics is reached from the Overview tab strip, never searched. It lists clients by name, so it must never become discoverable through Global Search.",
  },
  {
    route: "/financials/analytics/sources",
    reason: "The owner-only Sources tab of Analytics is reached from the Analytics tab strip, never searched. It reports bookings and money by referral source, so it must not become discoverable through Global Search.",
  },
  {
    route: "/financials/analytics/waitlist",
    reason: "The owner-only Waitlist tab of Analytics is reached from the Analytics tab strip, never searched. It reports invitation outcomes and the waiting list, so it must not become discoverable through Global Search.",
  },
  {
    route: "/financials/analytics/print",
    reason: "The printable form of the owner-only Analytics screen; reached only from that screen's Print link, never searched.",
  },
  {
    route: "/financials/statements",
    reason: "The Clients statements screens are new and are not yet reachable from the menu or Global Search; the search entry ships with the menu entry in the navigation change, so a destination is never searchable before it is linkable.",
  },
  {
    route: WAITLIST_OVER_INVITE_PATH,
    reason:
      "Owner-only invite-beyond-the-estimate page, reached from a link on the waitlist page. It follows its parent: the waitlist navigation entry is visible only to eligible owners, so listing this page in Global Search would offer a page its studio cannot otherwise reach. Search does not advertise it separately.",
  },
  {
    route: "/calendar/check-practitioner",
    reason:
      "Owner-only review of open appointments whose recorded practitioner may be wrong (HON-44, before completion becomes assigned-only). Reached from the owner's Calendar toolbar and Team settings (Review practitioner assignments), not a destination to search for.",
  },
  {
    route: "/dashboard/unfinished",
    reason:
      "The full list behind the dashboard's 'N visits not finished · View all' line (HON-45). A drill-down from the dashboard, not a destination to search for.",
  },
  {
    route: "/dashboard/no-next-visit",
    reason:
      "The owner's list behind the dashboard's 'Clients with no next booking' tile. A drill-down from the dashboard, not a destination to search for.",
  },
  {
    route: "/records/print",
    reason:
      "Print/export view of whichever Records section you are already in. Not a destination on its own; reached from /records.",
  },
  {
    route: "/settings/booking",
    reason:
      "Doorway or legacy URL that only redirects to a focused settings view. Each view is registered individually.",
  },
  {
    route: "/settings/calendar",
    reason:
      "Doorway or legacy URL that only redirects to a focused settings view. Each view is registered individually.",
  },
  {
    route: "/settings/forms",
    reason:
      "Doorway or legacy URL that only redirects to a focused settings view. Each view is registered individually.",
  },
  {
    route: "/settings/intake",
    reason:
      "Doorway or legacy URL that only redirects to a focused settings view. Each view is registered individually.",
  },
  {
    route: "/settings/payments",
    reason:
      "Doorway or legacy URL that only redirects to a focused settings view. Each view is registered individually.",
  },
  {
    route: "/settings/studio",
    reason:
      "Doorway or legacy URL that only redirects to a focused settings view. Each view is registered individually.",
  },
  {
    route: "/settings/tracking",
    reason:
      "Doorway or legacy URL that only redirects to a focused settings view. Each view is registered individually.",
  },
  ...LEGACY_WAITLIST_ROUTES.map(({ source }) => ({
    route: source,
    reason: "Former settings URL that permanently redirects to the owner waitlist workspace.",
  })),
  {
    route: WAITLIST_PATH,
    reason:
      "WAIT-02 operator queue for the new-client waitlist. Its navigation entry appears only for owners of studios with a live waitlist or existing entries, so advertising it in search would resolve to an empty surface for every studio that has not been enabled. Revisit when the capability is generally available rather than pilot-gated.",
  },
  {
    route: WAITLIST_REPLIES_PATH,
    reason:
      "Owner-only list of the replies people left when the offered times did not suit them (0319). It holds clients' own words, appears only when the reply feature is switched on, and is reached from the count on the waitlist page, so listing it in Global Search would offer an empty or refused page to everyone else.",
  },
  {
    route: WAITLIST_SEARCH_PATH,
    reason:
      "Owner-only name search over the waitlist, reached from a link on the waitlist page. It follows its parent: the waitlist navigation entry is visible only to eligible owners, so listing it in Global Search would offer an empty or refused page to everyone else.",
  },
  {
    route: WAITLIST_ARCHIVED_PATH,
    reason:
      "Owner-only read-only view of waitlist entries an owner removed, reached from a link on the waitlist page. It follows its parent: listing it in Global Search would offer an empty or refused page to every studio that has not enabled the waitlist and to non-owners.",
  },
  {
    route: WAITLIST_RELEASED_PATH,
    reason:
      "Owner-only read-only history of released and expired waitlist entries, reached from a link on the waitlist page. It follows its parent: listing it in Global Search would offer an empty or refused page to every studio that has not enabled the waitlist and to non-owners.",
  },
  {
    route: "/settings/payments/refresh",
    reason:
      "Payment-provider onboarding callback landing page, not a navigable setting.",
  },
  {
    route: "/settings/payments/return",
    reason:
      "Payment-provider onboarding callback landing page, not a navigable setting.",
  },
  {
    route: "/admin",
    reason:
      "Platform administration, authorized by an email allowlist and scoped ACROSS studios. Out of scope for studio search, which is deliberately single-studio.",
  },
  {
    route: "/admin/audit",
    reason: "Platform audit surface: raw change payloads, cross-studio.",
  },
  {
    route: "/admin/leads",
    reason: "Platform list of demo requests and early-access signups, outside every studio.",
  },
  {
    route: "/admin/onboarding",
    reason: "Platform list of drafts, invitations and agreements, cross-studio.",
  },
  {
    route: "/admin/ops-alerts",
    reason: "Platform operations surface, cross-studio.",
  },
  {
    route: "/admin/job-health",
    reason: "Platform operations surface, cross-studio.",
  },
  {
    route: "/admin/payments/manual-review",
    reason: "Platform payment review surface, cross-studio.",
  },
  {
    route: "/admin/revenue",
    reason: "Hone's own revenue, cross-studio.",
  },
  {
    route: "/admin/rollouts",
    reason: "Platform rollout control, cross-studio.",
  },
  {
    route: "/admin/studios",
    reason: "Platform directory of all studios, cross-studio.",
  },
  {
    route: "/admin/subscriptions",
    reason: "Platform list of Hone's own subscriptions, cross-studio.",
  },
  {
    route: "/admin/studios/new",
    reason: "Platform studio provisioning, cross-studio.",
  },
  {
    route: "/admin/support-access",
    reason: "Platform list of support access over all studios, cross-studio.",
  },
  {
    route: "/admin/texting",
    reason: "Which studios text and what they use, cross-studio.",
  },
  {
    route: "/admin/taxes",
    reason: "Where Hone collects tax on its own subscriptions, cross-studio.",
  },
  {
    route: "/admin/taxes/new",
    reason: "Starts tax collection on Hone's own subscriptions, cross-studio.",
  },
  {
    route: "/admin/taxes/invoices",
    reason: "Review of Hone's own invoices without tax, cross-studio.",
  },
  {
    route: "/admin/taxes/registration",
    reason: "Review of Hone's own tax registration, cross-studio.",
  },
  {
    route: "/admin/users",
    reason: "Platform count of people in all studios, cross-studio.",
  },
  {
    route: "/admin/terms-notice",
    reason: "Hone's own email to studio owners about new Terms, cross-studio.",
  },
];

export const NON_SEARCHABLE_RECORD_SECTIONS: ReadonlyArray<{
  section: string;
  reason: string;
}> = [
  {
    section: "incidents",
    reason:
      "Exposure Incidents. The history is owner-only (RLS-enforced) and the content is personal information about an exposed person. V1 deliberately kept it out of search advertising and V2-A does not change that posture.",
  },
];

export function normalizeNavText(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function isNavEntryVisible(entry: NavEntry, ctx: NavSearchContext): boolean {
  if (entry.visibility === "owner" && !ctx.isOwner) return false;
  if (entry.requiresFlag === "googleCalendar" && !ctx.googleCalendarEnabled) {
    return false;
  }
  if (entry.requiresFlag === "unpaidBalances" && ctx.unpaidBalancesEnabled !== true) return false;
  return true;
}

function rankEntry(
  entry: NavEntry,
  query: string,
  tokens: readonly string[],
): number | null {
  const title = normalizeNavText(entry.title);
  const keywords = entry.keywords.map(normalizeNavText);

  if (title === query) return 0;
  if (title.startsWith(query)) return 1;
  if (keywords.some((k) => k === query)) return 2;
  if (keywords.some((k) => k.startsWith(query))) return 3;
  if (title.includes(query)) return 4;
  if (keywords.some((k) => k.includes(query))) return 5;

  const haystack = `${title} ${keywords.join(" ")} ${normalizeNavText(entry.category)}`;
  if (tokens.length > 0 && tokens.every((t) => haystack.includes(t))) return 6;

  return null;
}

export type NavMatch = {
  entry: NavEntry;
  rank: number;
};

export function matchNavEntries(
  rawQuery: string,
  ctx: NavSearchContext,
): NavMatch[] {
  const query = normalizeNavText(rawQuery);
  const visible = NAV_ENTRIES.filter((e) => isNavEntryVisible(e, ctx));

  if (query.length === 0) {
    return visible
      .filter((e) => e.defaultShortcut === true)
      .sort((a, b) => a.priority - b.priority)
      .map((entry) => ({ entry, rank: 0 }));
  }

  const tokens = query.split(" ").filter(Boolean);
  const matches: NavMatch[] = [];
  for (const entry of visible) {
    const rank = rankEntry(entry, query, tokens);
    if (rank !== null) matches.push({ entry, rank });
  }

  matches.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.entry.priority - b.entry.priority ||
      (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0),
  );

  const byHref = new Set<string>();
  const deduped: NavMatch[] = [];
  for (const match of matches) {
    if (byHref.has(match.entry.href)) continue;
    byHref.add(match.entry.href);
    deduped.push(match);
  }
  return deduped;
}

export function navResults(query: string, ctx: NavSearchContext) {
  return matchNavEntries(query, ctx).map(({ entry }) => ({
    id: `page:${entry.id}`,
    type: "page" as const,
    title: entry.title,
    subtitle: entry.description,
    href: entry.href,
  }));
}

// Security: only links available to every signed-in role belong in the shared header.
export const SEARCH_SHORTCUTS = navResults("", { isOwner: false, googleCalendarEnabled: false });
