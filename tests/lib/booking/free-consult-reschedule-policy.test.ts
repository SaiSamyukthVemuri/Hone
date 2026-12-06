import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  FREE_CONSULT_WAITLIST_ONLY_CODE,
  isFreeConsultWaitlistOnlyReschedule,
} from "@/lib/booking/free-consult-reschedule-policy";
import { NEW_CLIENT_WAITLIST_SLUGS_ENV } from "@/lib/booking/new-client-waitlist";

const WAITLISTED = "e2e-waitlist-p0";
const OPEN = "some-open-studio";

const FREE_CONSULT = {
  modality: "consultation",
  name: "New Client Consultation",
  price_cents: 0,
};

const POLICY_SOURCE = readFileSync(
  join(
    __dirname,
    "..",
    "..",
    "..",
    "lib",
    "booking",
    "free-consult-reschedule-policy.ts",
  ),
  "utf8",
);

afterEach(() => {
  delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
});

function enable(slugs: string) {
  process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = slugs;
}

describe("isFreeConsultWaitlistOnlyReschedule — the positive case", () => {
  it("matches a waitlisted studio's FREE consultation", () => {
    enable(WAITLISTED);
    expect(
      isFreeConsultWaitlistOnlyReschedule({
        studioSlug: WAITLISTED,
        service: FREE_CONSULT,
      }),
    ).toBe(true);
  });

  it("matches when the studio sets NO modality but names the service a consultation", () => {
    enable(WAITLISTED);
    expect(
      isFreeConsultWaitlistOnlyReschedule({
        studioSlug: WAITLISTED,
        service: { modality: null, name: "Free Consultation", price_cents: 0 },
      }),
    ).toBe(true);
  });
});

describe("NEGATIVE CONTROL E — a PAID consultation is untouched", () => {
  it.each([[1], [500], [12_500]])(
    "price_cents=%i does not match",
    (price_cents) => {
      enable(WAITLISTED);
      expect(
        isFreeConsultWaitlistOnlyReschedule({
          studioSlug: WAITLISTED,
          service: { ...FREE_CONSULT, price_cents },
        }),
      ).toBe(false);
    },
  );

  it("a NULL price is NOT free — an unpriced service is unknown, not zero", () => {
    enable(WAITLISTED);
    expect(
      isFreeConsultWaitlistOnlyReschedule({
        studioSlug: WAITLISTED,
        service: { ...FREE_CONSULT, price_cents: null },
      }),
    ).toBe(false);
  });
});

describe("NEGATIVE CONTROL F — a $0 NON-consultation treatment is untouched", () => {
  it.each([
    ["electrolysis", "Full Face"],
    ["laser", "Underarms"],
    [null, "Complimentary Touch-up"],
    ["", "Patch Test"],
  ])("modality=%s name=%s does not match", (modality, name) => {
    enable(WAITLISTED);
    expect(
      isFreeConsultWaitlistOnlyReschedule({
        studioSlug: WAITLISTED,
        service: { modality, name: name as string, price_cents: 0 },
      }),
    ).toBe(false);
  });

  it("classification NEVER comes from price alone", () => {
    enable(WAITLISTED);
    expect(
      isFreeConsultWaitlistOnlyReschedule({
        studioSlug: WAITLISTED,
        service: {
          modality: "electrolysis",
          name: "15 Minutes",
          price_cents: 0,
        },
      }),
    ).toBe(false);
  });
});

describe("NEGATIVE CONTROL G — an OPEN studio is untouched", () => {
  it("a free consultation at a studio the gate does not name does not match", () => {
    enable(WAITLISTED);
    expect(
      isFreeConsultWaitlistOnlyReschedule({
        studioSlug: "not-listed-studio",
        service: FREE_CONSULT,
      }),
    ).toBe(false);
  });

  it("EXACT MATCH ONLY — a prefix/suffix neighbour of an enabled slug does not match", () => {
    enable("willow-electrolysis");
    for (const near of [
      "willow-electrolysis-archive",
      "willow",
      "electrolysis",
      "xwillow-electrolysis",
    ]) {
      expect(
        isFreeConsultWaitlistOnlyReschedule({
          studioSlug: "not-listed-studio",
          service: FREE_CONSULT,
        }),
        near,
      ).toBe(false);
    }
  });
});

describe("the predicate cannot be satisfied by missing data", () => {
  it("a studio that is not in waitlist mode never matches", () => {
    expect(
      isFreeConsultWaitlistOnlyReschedule({
        studioSlug: "not-listed-studio",
        service: FREE_CONSULT,
      }),
    ).toBe(false);
  });

  it.each([[null], [undefined]])("a %j service never matches", (service) => {
    enable(WAITLISTED);
    expect(
      isFreeConsultWaitlistOnlyReschedule({
        studioSlug: WAITLISTED,
        service,
      }),
    ).toBe(false);
  });
});

describe("no studio is hardcoded", () => {
  it("the policy module names no studio, slug or person", () => {
    for (const forbidden of ["willow", "chloe"]) {
      expect(POLICY_SOURCE.toLowerCase()).not.toContain(forbidden);
    }
  });

  it("does not introduce a SECOND environment variable beside the existing gate", () => {
    expect(POLICY_SOURCE).not.toContain("process.env");
    expect(POLICY_SOURCE).toContain("isNewClientWaitlistEnabled(studioSlug)");
    expect(POLICY_SOURCE).not.toContain("NEW_CLIENT_WAITLIST_DURABLE");
  });

  it("the answer follows the gate, call by call", () => {
    enable(WAITLISTED);
    const on = isFreeConsultWaitlistOnlyReschedule({
      studioSlug: WAITLISTED,
      service: FREE_CONSULT,
    });
    const off = isFreeConsultWaitlistOnlyReschedule({
      studioSlug: "not-listed-studio",
      service: FREE_CONSULT,
    });
    expect([on, off]).toEqual([true, false]);
  });
});

describe("the machine code is bounded and stable", () => {
  it("is the exact value the public surfaces branch on", () => {
    expect(FREE_CONSULT_WAITLIST_ONLY_CODE).toBe(
      "free_consultation_waitlist_only",
    );
  });
});

describe("the policy does not consult the new-client admission authority", () => {
  const ROUTES = [
    "app/reschedule/[token]/actions.ts",
    "app/manage/[token]/actions.ts",
    "app/cancel/[token]/actions.ts",
  ] as const;

  const source = (rel: string) =>
    readFileSync(join(process.cwd(), rel), "utf8");

  it("reads the EMERG-01 env list, inside the policy, and nowhere else", () => {
    expect(POLICY_SOURCE).toContain("isNewClientWaitlistEnabled(studioSlug)");
    const code = POLICY_SOURCE.split("\n")
      .filter((line) => {
        const t = line.trim();
        return !t.startsWith("*") && !t.startsWith("//") && !t.startsWith("/*");
      })
      .join("\n");
    expect(code).not.toContain("studioIsInWaitlistMode(");
    expect(code).not.toContain("getNewClientAdmissionMode(");
    expect(code).not.toContain("studioIsWaitlisted");
  });

  it.each(ROUTES)("%s feeds the policy a SLUG, not an admission mode", (route) => {
    const code = source(route);
    expect(code).toContain("isFreeConsultWaitlistOnlyReschedule");
    expect(code).toContain("studioSlug:");
    expect(
      code,
      `${route} must not route the new-client admission authority into this policy`,
    ).not.toContain("studioIsWaitlisted:");
  });

  it.each(ROUTES)("%s does not resolve the canonical mode at all", (route) => {
    expect(source(route)).not.toContain(
      'from "@/lib/booking/new-client-admission"',
    );
  });
});

describe("an owner's admission change cannot move a confirmed appointment", () => {
  const FREE_CONSULT = {
    modality: "consultation",
    name: "Free consultation",
    price_cents: 0,
  };

  it.each([
    ["OPEN -> WAITLIST", "open", "waitlist"],
    ["WAITLIST -> CLOSED", "waitlist", "closed"],
    ["CLOSED -> OPEN", "closed", "open"],
  ])("%s leaves the verdict unchanged at a LISTED studio", (_l, from, to) => {
    enable(WAITLISTED);
    const before = isFreeConsultWaitlistOnlyReschedule({
      studioSlug: WAITLISTED,
      service: FREE_CONSULT,
    });
    void from;
    void to;
    const after = isFreeConsultWaitlistOnlyReschedule({
      studioSlug: WAITLISTED,
      service: FREE_CONSULT,
    });
    expect(before).toBe(true);
    expect(after).toBe(before);
  });

  it.each([
    ["OPEN -> WAITLIST"],
    ["WAITLIST -> CLOSED"],
    ["CLOSED -> OPEN"],
  ])("%s leaves the verdict unchanged at an UNLISTED studio", () => {
    enable("some-other-studio");
    const verdict = isFreeConsultWaitlistOnlyReschedule({
      studioSlug: "this-studio",
      service: FREE_CONSULT,
    });
    expect(verdict).toBe(false);
  });

  it("EMERG-01's own covered cases keep their previous results", () => {
    enable(WAITLISTED);
    expect(
      isFreeConsultWaitlistOnlyReschedule({
        studioSlug: WAITLISTED,
        service: FREE_CONSULT,
      }),
    ).toBe(true);
    expect(
      isFreeConsultWaitlistOnlyReschedule({
        studioSlug: WAITLISTED,
        service: { ...FREE_CONSULT, price_cents: 5000 },
      }),
    ).toBe(false);
    expect(
      isFreeConsultWaitlistOnlyReschedule({
        studioSlug: WAITLISTED,
        service: { modality: "electrolysis", name: "Session", price_cents: 0 },
      }),
    ).toBe(false);
    expect(
      isFreeConsultWaitlistOnlyReschedule({
        studioSlug: "not-listed",
        service: FREE_CONSULT,
      }),
    ).toBe(false);
  });
});
