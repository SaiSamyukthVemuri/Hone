import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const { publicNewClientSurface, publicBookFormSurface, resolveAdmission } =
  await import("@/lib/booking/new-client-admission");
const { NEW_CLIENT_WAITLIST_SLUGS_ENV } = await import(
  "@/lib/booking/new-client-waitlist"
);

const ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

describe("the 4x2 cross-product of admission mode and structural readiness", () => {
  const CASES = [
    ["open", true, "booking_form", "the ordinary path"],
    ["open", false, "setup_notice", "readiness decides OPEN, and only OPEN"],
    ["waitlist", true, "waitlist_journey", "the waitlist is the surface"],
    ["waitlist", false, "waitlist_journey", "a waitlist exists FOR a studio with no slots"],
    ["closed", true, "closed_notice", "an intentional state"],
    ["closed", false, "closed_notice", "still true when the calendar is unset"],
    ["unknown", true, "unknown_notice", "a real state, not an absence"],
    ["unknown", false, "unknown_notice", "never collapses into a setup notice"],
  ] as const;

  for (const [mode, structurallyBookable, expected, why] of CASES) {
    it(`${mode} x ${structurallyBookable ? "bookable" : "structurally-unbookable"} -> ${expected} (${why})`, () => {
      expect(publicNewClientSurface({ mode, structurallyBookable })).toBe(expected);
    });
  }

  it("covers every cell: 4 modes x 2 readiness values, none omitted", () => {
    const seen = new Set(CASES.map(([m, b]) => `${m}:${b}`));
    for (const m of ["open", "waitlist", "closed", "unknown"]) {
      for (const b of [true, false]) {
        expect(seen.has(`${m}:${b}`), `missing cell ${m} x ${b}`).toBe(true);
      }
    }
    expect(CASES).toHaveLength(8);
  });
});

describe("the two states the P2 was about never reach the generic copy", () => {
  it("CLOSED never yields setup_notice, at either readiness value", () => {
    for (const structurallyBookable of [true, false]) {
      expect(
        publicNewClientSurface({ mode: "closed", structurallyBookable }),
      ).not.toBe("setup_notice");
    }
  });

  it("UNKNOWN never yields setup_notice, at either readiness value", () => {
    for (const structurallyBookable of [true, false]) {
      expect(
        publicNewClientSurface({ mode: "unknown", structurallyBookable }),
      ).not.toBe("setup_notice");
    }
  });

  it("CLOSED and UNKNOWN stay DISTINCT from each other", () => {
    expect(publicNewClientSurface({ mode: "closed", structurallyBookable: false })).not.toBe(
      publicNewClientSurface({ mode: "unknown", structurallyBookable: false }),
    );
  });

  it("setup_notice remains REACHABLE, so the repair did not delete the state", () => {
    expect(
      publicNewClientSurface({ mode: "open", structurallyBookable: false }),
    ).toBe("setup_notice");
  });
});

describe("WAITLIST when ordinary booking readiness is false", () => {
  it("is NOT hidden — the established behaviour, stated explicitly", () => {
    expect(
      publicNewClientSurface({ mode: "waitlist", structurallyBookable: false }),
    ).toBe("waitlist_journey");
  });

  it("is the SAME surface whether or not the studio is bookable", () => {
    expect(publicNewClientSurface({ mode: "waitlist", structurallyBookable: true })).toBe(
      publicNewClientSurface({ mode: "waitlist", structurallyBookable: false }),
    );
  });
});

describe("the page actually uses this function, and readiness no longer gates the region", () => {
  const PAGE = read("app/book/[slug]/page.tsx");

  it("derives its surface from the shared function rather than an inline condition", () => {
    expect(PAGE).toContain("publicNewClientSurface");
    expect(PAGE).toMatch(/const showAdmissionAwareForm = surface !== "setup_notice"/);
  });

  it("no longer gates the region on `bookable` alone", () => {
    expect(PAGE).not.toMatch(/\{bookable \? \(\s*<PublicBookForm/);
  });

  it("passes readiness DOWN so the existing-client branch keeps its answer", () => {
    expect(PAGE).toMatch(/structurallyBookable=\{bookable\}/);
  });
});

describe("existing-client authority is unchanged by this repair", () => {
  const FORM = read("app/book/[slug]/PublicBookForm.tsx");

  it("the prop defaults TRUE, so every pre-existing call site renders as before", () => {
    expect(FORM).toMatch(/structurallyBookable = true/);
  });

  it("an existing client at an unready studio still gets the readiness copy", () => {
    expect(
      publicBookFormSurface({
        clientType: "existing",
        newClientAdmission: "open",
        servicesCount: 3,
        structurallyBookable: false,
      }),
    ).toBe("existing_unavailable");
    expect(FORM).toContain('surface === "existing_unavailable"');
    expect(FORM).toContain("UNAVAILABLE_PUBLIC_BOOKING_MESSAGE");
  });

  it("the admission branches stay NEW-CLIENT only", () => {
    for (const flag of [
      "waitlistNewClient",
      "closedToNewClient",
      "unknownForNewClient",
    ]) {
      expect(FORM).toMatch(new RegExp(`const ${flag} =\\s*isNewClient &&`));
    }
  });
});

describe("presentation never reveals migration state", () => {
  const SLUG = "a-studio";
  const ORIGINAL = process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];

  it("a bridged and a cut-over WAITLIST render the SAME surface", () => {
    process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = SLUG;
    try {
      const bridged = resolveAdmission({
        storedMode: null,
        storedSetAt: null,
        readFailed: false,
        studioSlug: SLUG,
      });
      const cutOver = resolveAdmission({
        storedMode: "waitlist",
        storedSetAt: "2026-09-30T12:00:00.000Z",
        readFailed: false,
        studioSlug: SLUG,
      });

      expect(bridged.ok && bridged.source).toBe("legacy_bridge");
      expect(cutOver.ok && cutOver.source).toBe("persisted");

      for (const structurallyBookable of [true, false]) {
        const a = publicNewClientSurface({
          mode: bridged.ok ? bridged.mode : "unknown",
          structurallyBookable,
        });
        const b = publicNewClientSurface({
          mode: cutOver.ok ? cutOver.mode : "unknown",
          structurallyBookable,
        });
        expect(a).toBe("waitlist_journey");
        expect(
          b,
          "provenance must not change what a visitor is shown",
        ).toBe(a);
      }
    } finally {
      if (ORIGINAL === undefined) delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
      else process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = ORIGINAL;
    }
  });

  it("the FORM surface function cannot read provenance either", () => {
    const source = read("lib/booking/new-client-admission-surface.ts");
    const fn = source.slice(source.indexOf("export function publicBookFormSurface"));
    const body = fn.slice(0, fn.indexOf("\n}"));
    expect(body).not.toContain("source");
    expect(body).not.toContain("IsCutOver");
    expect(body).not.toContain("legacy_bridge");
    expect(body).not.toContain("persisted");
  });

  it("the surface function cannot read provenance at all", () => {
    const source = read("lib/booking/new-client-admission-surface.ts");
    const fn = source.slice(
      source.indexOf("export function publicNewClientSurface"),
    );
    const body = fn.slice(0, fn.indexOf("\n}"));
    expect(body).not.toContain("source");
    expect(body).not.toContain("IsCutOver");

    const page = read("app/book/[slug]/page.tsx");
    const call = page.slice(
      page.indexOf("publicNewClientSurface({"),
      page.indexOf("});", page.indexOf("publicNewClientSurface({")),
    );
    expect(call).toContain("mode:");
    expect(call).toContain("structurallyBookable:");
    expect(call).not.toContain("source");
  });
});
