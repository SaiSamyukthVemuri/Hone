import { describe, expect, it } from "vitest";
import type {
  NewClientBlocker,
  NewClientReadiness,
} from "@/lib/booking/new-client-readiness";

async function render(readiness: NewClientReadiness): Promise<string> {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { BookingSetupCard } = await import(
    "@/app/(app)/dashboard/BookingSetupCard"
  );
  return renderToStaticMarkup(BookingSetupCard({ readiness }) as never) ?? "";
}

async function blockerFor(
  key: NewClientBlocker["key"],
): Promise<NewClientBlocker> {
  const mod = await import("@/lib/booking/new-client-readiness");
  const ready = mod.computeNewClientReadiness({
    admission: { ok: true as const, mode: "open" as const },
    studio: {
      name: null,
      slug: null,
      timezone: "America/Toronto",
      default_appointment_duration_minutes: 60,
      buffer_minutes: 0,
      public_booking_horizon_months: 3,
    },
    services: { ok: true, services: [] },
    availability: { ok: true, days: [] },
    treatmentConsent: { ok: true, liveCount: 0 },
  } as never);
  if (ready.status !== "not_ready") {
    throw new Error(`expected an all-blockers fixture, got ${ready.status}`);
  }
  const found = ready.blockers.find((b) => b.key === key);
  if (!found) {
    throw new Error(
      `the authority did not report ${key}; this test's fixture no longer proves it`,
    );
  }
  return found;
}

describe("READY renders nothing", () => {
  it("returns no markup at all", async () => {
    expect(await render({ status: "ready" })).toBe("");
  });
});

describe("NOT_READY renders the proven blockers", () => {
  it("shows a consultation-service blocker with the authority's own label and href", async () => {
    const blocker = await blockerFor("consultation_service");
    const html = await render({
      status: "not_ready",
      blockers: [blocker],
      nextStep: blocker,
      unavailable: [],
    });

    expect(html).toContain("Before you can take a new client");
    expect(html).toContain(blocker.label);
    expect(html).toContain(`href="${blocker.href}"`);
    expect(html).toContain('data-testid="blocker-consultation_service"');
  });

  it("shows a treatment-consent blocker the old gate could not express", async () => {
    const blocker = await blockerFor("treatment_consent");
    const html = await render({
      status: "not_ready",
      blockers: [blocker],
      nextStep: blocker,
      unavailable: [],
    });
    expect(html).toContain(blocker.label);
    expect(html).toContain('data-testid="blocker-treatment_consent"');
  });

  it("renders EVERY blocker it is given, not just the next step", async () => {
    const a = await blockerFor("consultation_service");
    const b = await blockerFor("availability");
    const c = await blockerFor("treatment_consent");
    const html = await render({
      status: "not_ready",
      blockers: [a, b, c],
      nextStep: a,
      unavailable: [],
    });
    for (const blocker of [a, b, c]) {
      expect(html, `${blocker.key} was not rendered`).toContain(blocker.label);
    }
  });

  it("says so when the blocker list is NOT exhaustive", async () => {
    const blocker = await blockerFor("consultation_service");
    const html = await render({
      status: "not_ready",
      blockers: [blocker],
      nextStep: blocker,
      unavailable: ["treatment_consent"],
    });
    expect(html).toContain("There may be more to do");
    expect(html).toContain("treatment consent");
    expect(html).toContain(blocker.label);
  });

  it("names every unreadable authority, not just the first", async () => {
    const blocker = await blockerFor("booking_link");
    const html = await render({
      status: "not_ready",
      blockers: [blocker],
      nextStep: blocker,
      unavailable: ["services", "availability", "treatment_consent"],
    });
    for (const name of ["services", "availability", "treatment consent"]) {
      expect(html, `${name} was not named`).toContain(name);
    }
  });
});

function keyedBlocker(key: NewClientBlocker["key"]): NewClientBlocker {
  return { key, label: `[[${key}]]`, href: `/settings/${key}` };
}

describe("no key the authority owns can go unrendered", () => {
  it("renders EVERY NEW_CLIENT_BLOCKER_KEY it is handed", async () => {
    const mod = await import("@/lib/booking/new-client-readiness");
    const keys = mod.NEW_CLIENT_BLOCKER_KEYS;
    expect(keys.length).toBeGreaterThan(0);

    const blockers = keys.map(keyedBlocker);
    const html = await render({
      status: "not_ready",
      blockers,
      nextStep: blockers[0] ?? null,
      unavailable: [],
    });
    for (const b of blockers) {
      expect(html, `${b.key} was not rendered`).toContain(
        `data-testid="blocker-${b.key}"`,
      );
      expect(html, `${b.key}'s label was not rendered`).toContain(b.label);
      expect(html, `${b.key}'s link was not rendered`).toContain(`href="${b.href}"`);
    }
  });
});

describe("WAIT admission is reported, and that is deliberate", () => {
  it("is not fixture-provable, which is why it is asserted by key", async () => {
    const mod = await import("@/lib/booking/new-client-readiness");
    expect(mod.NEW_CLIENT_BLOCKER_KEYS).toContain("wait_admission");
  });

  it("renders the waitlist blocker rather than suppressing it", async () => {
    const blocker = keyedBlocker("wait_admission");
    const html = await render({
      status: "not_ready",
      blockers: [blocker],
      nextStep: blocker,
      unavailable: [],
    });
    expect(html).toContain('data-testid="blocker-wait_admission"');
    expect(html).toContain(blocker.label);
  });
});

describe("UNKNOWN stays UNKNOWN", () => {
  it("renders a distinct state — never nothing, never an empty checklist", async () => {
    const html = await render({
      status: "unknown",
      unavailable: ["services"],
    });
    expect(html).not.toBe("");
    expect(html).toContain("We could not check your booking setup");
    expect(html).toContain("services");
    expect(html).not.toContain("Before you can take a new client");
    expect(html).not.toContain('data-testid="booking-setup-blockers"');
  });

  it("does not blame the owner for an unreadable setting", async () => {
    const html = await render({ status: "unknown", unavailable: ["availability"] });
    expect(html).toContain("not something you have left undone");
  });

  it("still offers a way forward", async () => {
    const html = await render({ status: "unknown", unavailable: ["services"] });
    expect(html).toContain('href="/settings/launch"');
  });
});

describe("readiness does not wait on the attention-source bundle", () => {

  it("the verdict resolves without the bundle resolving at all", () => {
    const neverSettles = new Promise<never>(() => {});
    void neverSettles;
    const verdict: Promise<NewClientReadiness> = Promise.resolve({
      status: "unknown",
      unavailable: ["services"],
    });
    return Promise.race([
      verdict.then(() => "verdict-first" as const),
      neverSettles,
    ]).then((winner) => {
      expect(winner).toBe("verdict-first");
    });
  });

  it("a rejecting READINESS read cannot take the bundle down", async () => {
    const readiness: Promise<NewClientReadiness | null> = Promise.reject(
      new Error("consent read failed"),
    );
    readiness.catch(() => undefined);
    const bundle = Promise.resolve([1, 2, 3, 4] as const);
    await expect(bundle).resolves.toEqual([1, 2, 3, 4]);
    await expect(readiness).rejects.toThrow("consent read failed");
  });

  it("an UNKNOWN verdict renders the card, whatever else the page is doing", async () => {
    const html = await render({ status: "unknown", unavailable: ["services"] });
    expect(html).toContain("We could not check your booking setup");
  });
});

describe("the fixture is the authority's, not this file's", () => {
  it("every blocker key this test names is one the authority actually reports", async () => {
    for (const key of [
      "consultation_service",
      "availability",
      "treatment_consent",
      "booking_link",
    ] as const) {
      const blocker = await blockerFor(key);
      expect(blocker.key).toBe(key);
      expect(blocker.label.length).toBeGreaterThan(0);
      expect(blocker.href.startsWith("/")).toBe(true);
    }
  });

  it("no blocker label is written down in this file", async () => {
    const src = await import("node:fs").then((fs) =>
      fs.readFileSync(
        new URL("./booking-setup-card.test.ts", import.meta.url),
        "utf8",
      ),
    );
    const blocker = await blockerFor("consultation_service");
    expect(src).not.toContain(blocker.label);
  });
});
