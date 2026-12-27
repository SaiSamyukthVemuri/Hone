import { describe, expect, it, vi } from "vitest";
import { autoSendPostcareOnComplete } from "@/app/(app)/calendar/postcare-auto-send";
import { NO_AFTERCARE_OVERRIDES, resolveVisitAftercare } from "@/lib/postcare/visit-aftercare";

const APPT = "aaaaaaaa-0000-4000-8000-000000000001";
const STUDIO = "bbbbbbbb-0000-4000-8000-000000000002";
const ACTOR = "cccccccc-0000-4000-8000-000000000003";
const CLAIM = "2026-08-10T15:04:05.123+00:00";

function mainRow(mode: string, text: string | null = "Keep the area clean.") {
  return {
    id: APPT,
    status: "completed",
    starts_at: "2026-08-10T12:00:00.000Z",
    postcare_email_sent_at: null,
    postcare_email_send_attempts: 0,
    client: { name: "Jordan Sample", email: "jordan@example.test" },
    service: { name: "Treatment", modality: "electrolysis" },
    studio: {
      id: STUDIO, name: "Sample Studio", owner_email: "owner@example.test", timezone: "America/Toronto",
      postcare_delivery_mode: mode, postcare_aftercare_text: text,
      postcare_warning_signs_text: "Call us if it swells.", postcare_product_recommendations_text: null,
      postcare_review_url: null, postcare_review_prompt_text: null, postcare_contact_email: null,
    },
    practitioner: { display_name: "Avery" },
  };
}

type Overrides = { data?: unknown; error?: unknown };
function admin(row: ReturnType<typeof mainRow>, overrides: Overrides) {
  return {
    from: () => {
      let cols = "";
      const q: Record<string, unknown> = {};
      q.select = (c: string) => { cols = c; return q; };
      q.eq = () => q;
      q.maybeSingle = async () =>
        cols.includes("postcare_override_text")
          ? { data: overrides.data ?? null, error: overrides.error ?? null }
          : { data: row, error: null };
      return q;
    },
    rpc: async (fn: string) =>
      fn === "claim_postcare_send"
        ? { data: [{ result: "claimed", claimed_at: CLAIM }], error: null }
        : { data: [{ result: "settled" }], error: null },
  } as never;
}

const NULL_ROW = { postcare_override_text: null, postcare_skipped_at: null, service: { postcare_aftercare_text: null, postcare_auto_send: null } };
const PRE_MIGRATION = { error: { code: "42703", message: 'column appointments.postcare_override_text does not exist' } };

async function run(mode: string, overrides: Overrides, text?: string | null) {
  const send = vi.fn<(a: Record<string, unknown>) => Promise<{ ok: true }>>(async () => ({ ok: true as const }));
  const out = await autoSendPostcareOnComplete(APPT, STUDIO, ACTOR, {
    admin: admin(mainRow(mode, text), overrides),
    sendPostcare: send as never,
  });
  return { out, args: send.mock.calls.map((c) => c[0]) };
}

describe("resolveVisitAftercare", () => {
  it("returns the studio's own text and mode unchanged when nothing is overridden", () => {
    for (const aftercareText of ["Keep the area clean.", "", null, undefined]) {
      for (const deliveryMode of ["manual", "auto_on_complete", null, undefined, "unexpected"]) {
        expect(resolveVisitAftercare({ aftercareText, deliveryMode }, NO_AFTERCARE_OVERRIDES)).toEqual({ aftercareText, deliveryMode });
      }
    }
  });

  it("uses the visit text, then the service text, then the studio text", () => {
    const studio = { aftercareText: "Studio text", deliveryMode: "manual" };
    expect(resolveVisitAftercare(studio, { ...NO_AFTERCARE_OVERRIDES, serviceText: "Service text" }).aftercareText).toBe("Service text");
    expect(resolveVisitAftercare(studio, { ...NO_AFTERCARE_OVERRIDES, serviceText: "Service text", visitText: "Visit text" }).aftercareText).toBe("Visit text");
  });

  it("lets a service choose its own automatic sending, and a skipped visit never sends automatically", () => {
    const manual = { aftercareText: "t", deliveryMode: "manual" };
    const auto = { aftercareText: "t", deliveryMode: "auto_on_complete" };
    expect(resolveVisitAftercare(manual, { ...NO_AFTERCARE_OVERRIDES, serviceAutoSend: true }).deliveryMode).toBe("auto_on_complete");
    expect(resolveVisitAftercare(auto, { ...NO_AFTERCARE_OVERRIDES, serviceAutoSend: false }).deliveryMode).toBe("manual");
    expect(resolveVisitAftercare(auto, { ...NO_AFTERCARE_OVERRIDES, serviceAutoSend: true, visitSkippedAt: "2026-08-10T12:30:00Z" }).deliveryMode).toBe("manual");
  });
});

describe("automatic aftercare with no per-service or per-visit settings", () => {
  it("sends exactly what it sent before 0511, whether or not the columns exist yet", async () => {
    for (const mode of ["auto_on_complete", "manual"]) {
      const before = await run(mode, PRE_MIGRATION);
      const after = await run(mode, { data: NULL_ROW });
      expect(after.out).toBe(before.out);
      expect(JSON.stringify(after.args)).toBe(JSON.stringify(before.args));
    }
    const sent = await run("auto_on_complete", { data: NULL_ROW });
    expect(sent.out).toBe("sent");
    expect(sent.args[0].aftercareText).toBe("Keep the area clean.");
    expect((await run("manual", { data: NULL_ROW })).out).toBe("skipped_mode");
  });

  it("does not send on an unreadable override row other than a missing column", async () => {
    const r = await run("auto_on_complete", { error: { code: "57014", message: "canceling statement" } });
    expect(r.out).toBe("load_error");
    expect(r.args).toHaveLength(0);
  });
});

describe("automatic aftercare with per-service and per-visit settings", () => {
  it("sends the visit text for this visit", async () => {
    const r = await run("auto_on_complete", { data: { ...NULL_ROW, postcare_override_text: "Just for today." } });
    expect(r.args[0].aftercareText).toBe("Just for today.");
  });

  it("sends a service's text even when the studio has none", async () => {
    const r = await run("auto_on_complete", { data: { ...NULL_ROW, service: { postcare_aftercare_text: "Service care.", postcare_auto_send: null } } }, null);
    expect(r.out).toBe("sent");
    expect(r.args[0].aftercareText).toBe("Service care.");
  });

  it("skips a visit staff chose to skip", async () => {
    const r = await run("auto_on_complete", { data: { ...NULL_ROW, postcare_skipped_at: "2026-08-10T12:30:00Z" } });
    expect(r.out).toBe("skipped_mode");
    expect(r.args).toHaveLength(0);
  });

  it("follows the service's own automatic setting over the studio's", async () => {
    expect((await run("manual", { data: { ...NULL_ROW, service: { postcare_aftercare_text: null, postcare_auto_send: true } } })).out).toBe("sent");
    expect((await run("auto_on_complete", { data: { ...NULL_ROW, service: { postcare_aftercare_text: null, postcare_auto_send: false } } })).out).toBe("skipped_mode");
  });
});

describe("a visit change saved just before the automatic send claims it", () => {
  function racing(change: Record<string, unknown>) {
    const overrides: Overrides = { data: { ...NULL_ROW } };
    const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const base = admin(mainRow("auto_on_complete"), overrides) as unknown as { from: unknown };
    const db = {
      from: base.from,
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcs.push({ fn, args });
        if (fn === "claim_postcare_send") {
          overrides.data = { ...NULL_ROW, ...change };
          return { data: [{ result: "claimed", claimed_at: CLAIM }], error: null };
        }
        return { data: [{ result: fn === "release_postcare_claim" ? "released" : "settled" }], error: null };
      },
    } as never;
    return { db, rpcs };
  }

  it("does not send a visit staff skipped, and gives the claim back without recording a failure", async () => {
    const { db, rpcs } = racing({ postcare_skipped_at: "2026-08-10T12:30:00Z" });
    const send = vi.fn(async () => ({ ok: true as const }));
    const out = await autoSendPostcareOnComplete(APPT, STUDIO, ACTOR, { admin: db, sendPostcare: send as never });
    expect(out).toBe("skipped_mode");
    expect(send).not.toHaveBeenCalled();
    expect(rpcs.map((r) => r.fn)).toEqual(["claim_postcare_send", "release_postcare_claim"]);
    expect(rpcs[1].args).toEqual({ p_appointment_id: APPT, p_studio_id: STUDIO, p_claimed_at: CLAIM });
  });

  it("sends the visit text saved just before the claim", async () => {
    const { db } = racing({ postcare_override_text: "Saved just now." });
    const send = vi.fn<(a: Record<string, unknown>) => Promise<{ ok: true }>>(async () => ({ ok: true as const }));
    const out = await autoSendPostcareOnComplete(APPT, STUDIO, ACTOR, { admin: db, sendPostcare: send as never });
    expect(out).toBe("sent");
    expect(send.mock.calls[0][0].aftercareText).toBe("Saved just now.");
  });
});

describe("a visit's settings cannot be read", () => {
  const FAIL = { data: null, error: { code: "57014", message: "canceling statement" } };
  const OK = { data: { ...NULL_ROW, postcare_override_text: "Just for today." }, error: null };

  async function reads(answers: Array<typeof FAIL | typeof OK>, mode = "auto_on_complete") {
    let n = 0;
    const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const base = admin(mainRow(mode), {}) as unknown as { from: () => Record<string, unknown> };
    const db = {
      from: () => {
        const q = base.from();
        const select = q.select as (c: string) => unknown;
        q.select = (c: string) => {
          select(c);
          if (c.includes("postcare_override_text")) q.maybeSingle = async () => answers[Math.min(n++, answers.length - 1)];
          return q;
        };
        return q;
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcs.push({ fn, args });
        return { data: [fn === "claim_postcare_send" ? { result: "claimed", claimed_at: CLAIM } : { result: "settled" }], error: null };
      },
    } as never;
    const send = vi.fn<(a: Record<string, unknown>) => Promise<{ ok: true }>>(async () => ({ ok: true as const }));
    const out = await autoSendPostcareOnComplete(APPT, STUDIO, ACTOR, { admin: db, sendPostcare: send as never });
    return { out, rpcs, texts: send.mock.calls.map((c) => c[0].aftercareText) };
  }

  it("tries again and sends the right text once", async () => {
    for (const answers of [[FAIL, OK], [OK, FAIL, OK], [FAIL, FAIL, OK]]) {
      const r = await reads(answers);
      expect(r.out).toBe("sent");
      expect(r.texts).toEqual(["Just for today."]);
    }
  });

  it("records a failed send when it stays unreadable, so the visit shows it and staff can send it", async () => {
    for (const answers of [[FAIL], [OK, FAIL]]) {
      const r = await reads(answers);
      expect(r.out).toBe("load_error");
      expect(r.texts).toEqual([]);
      expect(r.rpcs.map((c) => c.fn)).toEqual(["claim_postcare_send", "settle_postcare_send"]);
      expect(r.rpcs[1].args).toMatchObject({ p_claimed_at: CLAIM, p_success: false, p_retryable: true });
    }
  });

  it("records no failure for a studio that sends by hand", async () => {
    const r = await reads([FAIL], "manual");
    expect(r.out).toBe("load_error");
    expect(r.rpcs).toEqual([]);
  });
});
