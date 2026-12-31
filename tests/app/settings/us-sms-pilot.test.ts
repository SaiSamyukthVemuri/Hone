// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UsSmsPilot } from "@/app/(app)/settings/integrations/text-messaging/UsSmsPilot";
import { acceptUsSmsPilot, withdrawUsSmsPilot } from "@/app/(app)/settings/integrations/text-messaging/us-sms-pilot-actions";
import { readUsSmsPilot } from "@/lib/sms/us-sms-pilot";
import { US_SMS_PILOT, type PilotReceipt } from "@/lib/sms/us-sms-pilot-copy";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";

const m = vi.hoisted(() => ({ actor: vi.fn(), rpc: vi.fn(), refresh: vi.fn(), invalidate: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: m.invalidate }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: m.refresh }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: m.actor }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: m.rpc }) }));

const studio = randomUUID();
const actor = { role: "owner", user_id: randomUUID(), active: true, studio_id: studio };
const identity = { practitioner: actor, studio: { id: studio, send_confirmation_sms: true, send_2h_sms_reminders: true } };
const grant = randomUUID();
const offer = {
  state: "offered", grant_id: grant, expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  terms_version: "us_sms_pilot_v1", max_parts: 89, confirmations: false, reminder_24h: false, reminder_2h: false,
};
const accepted = { ...offer, state: "accepted", reminder_24h: true };
const base = { p_studio_id: studio, p_owner_user_id: actor.user_id };
const args = { ...base, p_grant_id: grant, p_terms_version: "us_sms_pilot_v1",
  p_confirmations: false, p_reminder_24h: true, p_reminder_2h: false };
const returned = (data: unknown) => ({ data, error: null });
const read = () => readUsSmsPilot(createAdminClient(), studio, actor.user_id);
const writes = () => m.rpc.mock.calls.filter(([name]) => name !== "read_us_sms_pilot" && name !== "us_texting_entitlement");
let initial: PilotReceipt;
let host: HTMLDivElement;
let root: Root;
const apply = () => ({
  proof: initial.proof, agreed: true, confirmations: false, reminder_24h: true, reminder_2h: false,
});
const button = (label: string) => {
  const match = Array.from(host.querySelectorAll("button")).find(el => el.textContent === label);
  if (!match) throw new Error("Missing " + label);
  return match;
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  m.invalidate.mockReset();
  m.refresh.mockReset();
  m.actor.mockReset().mockResolvedValue(identity);
  m.rpc.mockReset().mockResolvedValueOnce(returned(offer));
  const result = await read();
  if (typeof result === "string") throw new Error("Missing synthetic offer");
  initial = result.receipt;
  m.rpc.mockClear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("US appointment text sponsorship", () => {
  it("binds a finite exact offer without exposing grant or owner data", async () => {
    expect(initial.proof).toMatch(/^[a-f0-9]{64}$/);
    for (const raw of [studio, actor.user_id, grant]) expect(JSON.stringify(initial)).not.toContain(raw);
    for (const max_parts of [1, 500]) {
      m.rpc.mockResolvedValueOnce(returned({ ...offer, max_parts }));
      expect(await read()).toMatchObject({ receipt: { maxParts: max_parts } });
    }
    for (const patch of [
      { grant_id: "missing" }, { max_parts: 0 }, { max_parts: 501 }, { max_parts: 0.5 }, { max_parts: "12" },
      { state: "accepted" }, { state: "approved" }, { terms_version: "us_sms_pilot_v2" }, { confirmations: true },
      { reminder_24h: null }, { reminder_2h: 1 }, { email: "private" }, { expires_at: "2030-01-01" },
      { expires_at: new Date(Date.now() + 721 * 3_600_000).toISOString() }, { expires_at: new Date(0).toISOString() },
    ]) {
      m.rpc.mockResolvedValueOnce(returned({ ...offer, ...patch }));
      expect(await read()).toBe("unreadable");
    }
    m.rpc.mockResolvedValueOnce(returned({ state: "unavailable" }));
    expect(await read()).toBe("unavailable");
    expect(writes()).toEqual([]);
  });

  it("requires the current selected studio, a fresh verified owner and the exact offer", async () => {
    for (const patch of [{ role: "practitioner" }, { active: false }, { user_id: null }, { studio_id: randomUUID() }]) {
      m.actor.mockResolvedValueOnce({ ...identity, practitioner: { ...actor, ...patch } });
      expect((await acceptUsSmsPilot(apply())).ok).toBe(false);
    }
    m.actor.mockRejectedValueOnce(new IdentityRefusalError("studio-choice-required", "private"));
    expect((await withdrawUsSmsPilot(initial.proof)).ok).toBe(false);
    expect(m.rpc).not.toHaveBeenCalled();
    const another = randomUUID();
    for (const changed of [
      { studio: { id: another }, practitioner: { ...actor, studio_id: another } },
      { ...identity, practitioner: { ...actor, user_id: another } },
    ]) {
      m.actor.mockResolvedValueOnce(changed).mockResolvedValueOnce(changed);
      m.rpc.mockResolvedValueOnce(returned(offer)).mockResolvedValueOnce(returned(offer));
      expect((await acceptUsSmsPilot(apply())).ok).toBe(false);
      expect((await withdrawUsSmsPilot(initial.proof)).ok).toBe(false);
      expect(m.rpc).toHaveBeenLastCalledWith("read_us_sms_pilot", {
        p_studio_id: changed.studio.id, p_owner_user_id: changed.practitioner.user_id,
      });
    }
    for (const changed of [
      { state: "unavailable" }, { ...offer, state: "expired", expires_at: new Date(0).toISOString() },
      { ...offer, state: "revoked" }, accepted, { ...offer, max_parts: 90 }, { ...offer, grant_id: randomUUID() },
      { ...offer, expires_at: new Date(Date.now() + 2 * 86_400_000).toISOString() },
    ]) {
      m.rpc.mockResolvedValueOnce(returned(changed)).mockResolvedValueOnce(returned(changed));
      expect((await acceptUsSmsPilot(apply())).ok).toBe(false);
      expect((await withdrawUsSmsPilot(initial.proof)).ok).toBe(false);
    }
    expect(writes()).toEqual([]);
  });

  it("requires a fresh affirmative agreement and at least one boolean appointment choice", async () => {
    for (const input of [
      { ...apply(), agreed: false }, { ...apply(), reminder_24h: false }, { ...apply(), waitlist: true },
      { ...apply(), proof: "" }, { ...apply(), cancellations: true }, { ...apply(), reschedules: true },
    ]) expect((await acceptUsSmsPilot(input)).ok).toBe(false);
    expect(m.rpc).not.toHaveBeenCalled();
    for (const access of ["legacy", "paid", "sponsored", "paused", "billing_review", "not_owner", "unreadable"]) {
      m.rpc.mockResolvedValueOnce(returned(offer)).mockResolvedValueOnce(returned(access));
      expect((await acceptUsSmsPilot(apply())).ok).toBe(false);
    }
    expect(writes()).toEqual([]);
  });

  it.each(["accepted", "already_accepted"])("requires an exact %s receipt after a held setup", async outcome => {
    m.rpc.mockResolvedValueOnce(returned(offer)).mockResolvedValueOnce(returned("out_of_scope"))
      .mockResolvedValueOnce(returned(outcome)).mockResolvedValueOnce(returned(accepted));
    const answer = await acceptUsSmsPilot(apply());
    expect(answer).toMatchObject({ ok: true, data: { state: "accepted", termsVersion: "us_sms_pilot_v1", expiresAt: offer.expires_at, maxParts: 89,
      choices: { confirmations: false, reminder_24h: true, reminder_2h: false } } });
    expect(m.rpc.mock.calls).toEqual([
      ["read_us_sms_pilot", base], ["us_texting_entitlement", { ...base, p_stage: "setup" }],
      ["accept_us_sms_pilot", args], ["read_us_sms_pilot", base],
    ]);
    expect(m.invalidate).toHaveBeenCalledExactlyOnceWith("/settings", "layout");
  });

  it("does not claim success after a lost, denied, expired or contradictory acceptance", async () => {
    for (const saved of [null, { state: "unavailable" }, { ...accepted, reminder_2h: true }, { ...accepted, max_parts: 50 },
      { ...accepted, grant_id: randomUUID() }, { ...accepted, state: "revoked" }, { ...accepted, state: "expired" }]) {
      m.rpc.mockResolvedValueOnce(returned(offer)).mockResolvedValueOnce(returned("no_plan"))
        .mockResolvedValueOnce(returned("already_accepted")).mockResolvedValueOnce(returned(saved));
      expect((await acceptUsSmsPilot(apply())).ok).toBe(false);
    }
    for (const reply of [returned("denied"), returned(false), { data: "accepted", error: { message: "private" } }]) {
      m.rpc.mockResolvedValueOnce(returned(offer)).mockResolvedValueOnce(returned("no_plan")).mockResolvedValueOnce(reply);
      const result = await acceptUsSmsPilot(apply());
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain("private");
    }
    expect(m.invalidate).not.toHaveBeenCalled();
  });

  it("shows terms, starts blank, requires renewed agreement after edits and records only one choice per click", async () => {
    await act(async () => root.render(createElement(UsSmsPilot, { initial, canAccept: true })));
    const boxes = host.querySelectorAll("input");
    expect(boxes).toHaveLength(4);
    for (const box of boxes) expect(box.checked).toBe(false);
    for (const line of [...US_SMS_PILOT.lines, US_SMS_PILOT.agreement]) expect(host.textContent).toContain(line);
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/sms-terms");
    expect(button("Accept sponsorship").disabled).toBe(true);
    await act(async () => boxes[0]!.click());
    await act(async () => boxes[3]!.click());
    expect(button("Accept sponsorship").disabled).toBe(false);
    await act(async () => boxes[1]!.click());
    expect(boxes[3]!.checked).toBe(false);
    await act(async () => boxes[0]!.click());
    expect(button("Accept sponsorship").disabled).toBe(true);
    await act(async () => boxes[3]!.click());
    expect(m.rpc).not.toHaveBeenCalled();
    m.rpc.mockResolvedValueOnce(returned(offer)).mockResolvedValueOnce(returned("no_plan"))
      .mockResolvedValueOnce(returned("accepted")).mockResolvedValueOnce(returned(accepted));
    const accept = button("Accept sponsorship");
    await act(async () => { accept.click(); accept.click(); });
    expect(writes()).toEqual([["accept_us_sms_pilot", args]]);
    expect(host.querySelectorAll("input")).toHaveLength(0);
    expect(host.textContent).toContain("US text sponsorship accepted");
    expect(host.textContent).toContain("Choices on the receipt · 24-hour reminders");
    expect(host.textContent).toContain("Agreement recorded · " + US_SMS_PILOT.agreement);
    expect(host.textContent).not.toMatch(/Texting enabled|Texts are on|Choose your number/);
    for (const raw of [studio, actor.user_id, grant, initial.proof]) expect(host.innerHTML).not.toContain(raw);
    expect(m.refresh).toHaveBeenCalledTimes(1);
  });

  it("removes the read-only example on withdrawal or expiry before the next page refresh", async () => {
    vi.useFakeTimers();
    try {
      const current: PilotReceipt = { ...initial, state: "accepted", choices: {
        confirmations: false, reminder_24h: true, reminder_2h: false,
      }, expiresAt: new Date(Date.now() + 1_000).toISOString() };
      const preview = { label: "Only a preview", version: "appointment_sms_pilot_v1_2",
        lines: ["No action taken"], terms: { href: "/sms-terms", label: "Text messaging terms" } };
      await act(async () => root.render(createElement(UsSmsPilot, { initial: current, canAccept: false, preview })));
      const example = () => host.querySelector<HTMLInputElement>("details input");
      expect(example()?.disabled).toBe(true);
      expect(example()?.checked).toBe(false);
      await act(async () => button("End sponsorship").click());
      expect(example()).toBeNull();
      await act(async () => button("Go back").click());
      expect(example()?.disabled).toBe(true);
      await act(async () => { vi.advanceTimersByTime(1_000); });
      expect(example()).toBeNull();
      expect(host.textContent).not.toContain("Only a preview");
      expect(m.rpc).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes the decision controls at expiry even when the owner leaves the offer open", async () => {
    vi.useFakeTimers();
    try {
      const soon = { ...initial, expiresAt: new Date(Date.now() + 1_000).toISOString() };
      await act(async () => root.render(createElement(UsSmsPilot, { initial: soon, canAccept: true })));
      expect(button("Accept sponsorship")).toBeDefined();
      await act(async () => { vi.advanceTimersByTime(1_000); });
      expect(host.textContent).toContain("US text sponsorship expired");
      expect(host.querySelector("button, input")).toBeNull();
      expect(m.rpc).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not claim withdrawal from a lost reply or a different receipt", async () => {
    m.rpc.mockResolvedValueOnce(returned(accepted));
    const saved = await read();
    if (typeof saved === "string") throw new Error("Missing synthetic grant");
    await act(async () => root.render(createElement(UsSmsPilot, { initial: saved.receipt, canAccept: false })));
    await act(async () => button("End sponsorship").click());
    m.rpc.mockResolvedValueOnce(returned(accepted)).mockRejectedValueOnce(new Error("confidential failure"));
    await act(async () => button("Confirm withdrawal").click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("couldn’t confirm");
    expect(host.textContent).not.toMatch(/sponsorship ended|confidential failure/);
    m.rpc.mockResolvedValueOnce(returned(accepted)).mockResolvedValueOnce(returned("revoked"))
      .mockResolvedValueOnce(returned({ ...accepted, state: "revoked", grant_id: randomUUID() }));
    expect((await withdrawUsSmsPilot(saved.receipt.proof)).ok).toBe(false);
    expect(m.refresh).not.toHaveBeenCalled();
    expect(m.invalidate).not.toHaveBeenCalled();
  });

  it.each([offer, accepted])("lets the owner end an $state grant when setup is unavailable", async snapshot => {
    m.rpc.mockResolvedValueOnce(returned(snapshot));
    const grantRead = await read();
    if (typeof grantRead === "string") throw new Error("Missing synthetic grant");
    await act(async () => root.render(createElement(UsSmsPilot, { initial: grantRead.receipt, canAccept: false })));
    expect(host.textContent).not.toContain("Accept sponsorship");
    await act(async () => button(snapshot.state === "offered" ? "Decline offer" : "End sponsorship").click());
    if (snapshot.state === "accepted") {
      expect(host.textContent).toContain("Ending sponsorship stops coverage.");
      expect(host.textContent).not.toContain("another offer");
    } else {
      expect(host.textContent).toContain("Decline this offer");
    }
    expect(writes()).toEqual([]);
    await act(async () => button("Go back").click());
    expect(writes()).toEqual([]);
    await act(async () => button(snapshot.state === "offered" ? "Decline offer" : "End sponsorship").click());
    m.rpc.mockResolvedValueOnce(returned(snapshot)).mockResolvedValueOnce(returned("revoked"))
      .mockResolvedValueOnce(returned({ ...snapshot, state: "revoked" }));
    await act(async () => button("Confirm withdrawal").click());
    expect(writes()).toEqual([["withdraw_us_sms_pilot", { ...base, p_grant_id: grant }]]);
    expect(host.textContent).toContain("US text sponsorship ended");
    expect(host.textContent).toContain("no longer covers any texts");
    expect(host.querySelector("button")).toBeNull();
    expect(m.rpc.mock.calls.some(([name]) => name === "us_texting_entitlement")).toBe(false);
  });
});
