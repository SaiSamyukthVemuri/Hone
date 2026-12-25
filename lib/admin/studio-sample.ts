import type { StudioRecord } from "./studios";
import { standingAt } from "./business/definitions";
import type { Sample } from "./business/sample";
import { longDate } from "@/lib/commercial/statement";
import { PLANS } from "@/lib/subscriptions/plans";
import { dayOf } from "./business/period";
import { samplePerson, samplePlace } from "./studio-page";

const REGION: Record<string, [string, string]> = {
  "British Columbia": ["CA", "BC"], Illinois: ["US", "IL"], "Nova Scotia": ["CA", "NS"], Colorado: ["US", "CO"], Ontario: ["CA", "ON"], Washington: ["US", "WA"], Massachusetts: ["US", "MA"],
};

export function sampleStudioRecords({ book, states }: Sample): StudioRecord[] {
  const at = standingAt(book, Date.parse(book.now));
  return book.studios.map((s): StudioRecord => {
    const change = at.get(s.id) ?? null;
    const team = book.people!.filter((p) => p.studioId === s.id);
    const head = team.find((p) => p.role === "owner");
    const owner = samplePerson(head?.key ?? s.id);
    const plan = change ? (change.plan === "studio" ? "studio" : "solo") : "studio";
    const closure = states[s.id]?.closure;
    const [country, region] = REGION[samplePlace(s.id, s.name)[0].split(", ")[1]!]!;
    const ended = change?.state === "ended";
    const kind = ((): StudioRecord["kind"] => {
      const label = PLANS[plan].label;
      if (ended) return { key: "canceled", label: label + ", canceled", tone: "warning", detail: null };
      if (change && change.monthlyCents !== 0) return { key: "paid", label: label + (change.monthlyCents === 100 ? ", $1 per month" : ", paid"), tone: "success", detail: null, ...(change.monthlyCents === 100 ? { dollar: true } : {}) };
      if (s.access === "internal") return { key: "internal", label: label + ", internal", tone: "neutral", detail: null };
      if (s.trialUntil) return { key: "free_until", label: `${label}, free through ${longDate(dayOf(s.trialUntil))}`, tone: "info", detail: null };
      return s.grandfathered ? { key: "grandfathered", label: label + ", grandfathered", tone: "neutral", detail: null } : { key: "complimentary", label: label + ", complimentary", tone: "neutral", detail: null };
    })();
    return {
      id: s.id, name: s.name, slug: s.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), ownerName: head ? owner.name : null, ownerEmail: owner.email, createdAt: s.createdAt, joined: true, invite: "accepted",
      invitedUntil: null, invitationEndedAt: null, missing: [], kind, plan: ended ? null : plan, country, region,
      subscription: change ? {
        studioId: s.id, plan, status: ended ? "canceled" : change.state === "past_due" || change.state === "paused" ? change.state : change.endsAt ? "canceling" : "active", pending: null, cancelAt: ended ? null : change.endsAt, canceledAt: ended ? change.at : null,
        unpaidSince: change.state === "past_due" ? change.at : null, unpaidInvoice: null, writtenOff: false, decides: true, customer: "", subscription: "",
      } : null,
      lifecycle: closure ? { key: closure.kind, stopsAt: closure.at } : ended ? { key: "ended", stopsAt: change!.at } : change?.state === "paused" ? { key: "paused", stopsAt: change.at } : change?.endsAt ? { key: "ending", stopsAt: change.endsAt } : { key: "active", stopsAt: null },
      lastActivityAt: team.map((p) => p.lastUsedAt).filter((x) => x !== null).sort().at(-1) ?? null,
    };
  });
}
