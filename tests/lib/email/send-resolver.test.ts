import { describe, expect, it, vi } from "vitest";
import { TEMPLATES } from "@/lib/email/render/registry";
import { clientEmailData } from "@/lib/email/render/send-data";
import { resolveClientEmail, startSnapshotRead, type PublishedSnapshot, type SnapshotReader } from "@/lib/email/render/send-resolver";
import type { TemplateContent } from "@/lib/email/render/types";

const NOW = new Date("2026-12-17T15:00:00Z");
const CLAIM = "https://app.example/invitation/tok_Sample-123";
const FALLBACK = { subject: "Code subject · Ref W-1", html: "<p>code html</p>", text: "code text" };
const studio = { id: "studio-a", name: "Sample Studio", timezone: "America/Toronto", owner_email: "owner@sample.example" };

function owned(subject: string, version = 4): PublishedSnapshot {
  const content: TemplateContent = { ...TEMPLATES.waitlist_invitation.defaultContent(), subject: [{ type: "text", text: subject }] };
  return { activated: true, version, content, override: null, branding: { designKey: "botanical" }, logoUrl: null };
}
const inactive: PublishedSnapshot = { activated: false, version: null, content: null, override: null, branding: null, logoUrl: null };

function resolve(read: SnapshotReader, studioId = studio.id) {
  return resolveClientEmail({
    studioId,
    templateKey: "waitlist_invitation",
    fallback: FALLBACK,
    subjectReference: "W-1",
    now: NOW,
    data: () => clientEmailData({ studio, clientName: null, expiresLabel: "Saturday, December 19, 2026 at 10:00 AM EST (America/Toronto)", actions: { claimOpening: CLAIM } }),
    read,
  });
}

describe("published template resolver", () => {
  it("returns the code email byte for byte while the studio is not activated", async () => {
    const r = await resolve(async () => inactive);
    expect({ subject: r.subject, html: r.html, text: r.text }).toEqual(FALLBACK);
    expect(r).toMatchObject({ source: "fallback", reason: "inactive" });
  });

  it("falls back when the activation or the published version cannot be read", async () => {
    const r = await resolve(async () => { throw new Error("db down"); });
    expect(r.html).toBe(FALLBACK.html);
    expect(r).toMatchObject({ source: "fallback", reason: "read_failed" });
  });

  it("a read that never answers is cut off and the code email goes out", async () => {
    const pending = startSnapshotRead(studio.id, "waitlist_invitation", () => new Promise(() => {}), 20);
    const r = await resolveClientEmail({ studioId: studio.id, templateKey: "waitlist_invitation", fallback: FALLBACK, data: () => clientEmailData({ studio, clientName: null }), pending });
    expect(r).toMatchObject({ source: "fallback", reason: "read_failed", html: FALLBACK.html });
  });

  it("falls back when the studio is activated but has published nothing for this email", async () => {
    const r = await resolve(async () => ({ ...inactive, activated: true }));
    expect(r).toMatchObject({ source: "fallback", reason: "not_published" });
  });

  it("a published restore of Hone's default renders the default wording with the studio's branding", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://app.example");
    try {
      const r = await resolve(async () => ({ ...owned("unused", 5), content: null }));
      expect(r).toMatchObject({ source: "published", version: 5 });
      expect(r.subject).not.toBe(FALLBACK.subject);
      expect(r.subject).toContain("Ref W-1");
      expect(r.html).toContain("https://app.example/email/botanical-leaves.png");
      expect(r.html).toContain(CLAIM);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("falls back when the published content no longer parses", async () => {
    const r = await resolve(async () => ({ ...owned("x"), content: { subject: "not a template" } }));
    expect(r).toMatchObject({ source: "fallback", reason: "unreadable" });
  });

  it("uses the owner's published wording with the code's reference and exact secure link", async () => {
    const r = await resolve(async () => owned("An opening at our studio"));
    expect(r).toMatchObject({ source: "published", version: 4 });
    expect(r.subject).toBe("An opening at our studio · Ref W-1");
    expect(r.html).toContain(`href="${CLAIM}"`);
    expect(r.text).toContain(`Choose a time: ${CLAIM}`);
    expect(r.text).toContain("This invitation expires Saturday, December 19, 2026 at 10:00 AM EST (America/Toronto).");
  });

  it("an owner's wording cannot carry a link in place of the secure one", async () => {
    const snap = owned("Opening");
    const content = snap.content as TemplateContent;
    content.sections = content.sections.map((s) => (s.kind === "actionButton" ? { ...s, label: [{ type: "link", href: "https://evil.example", text: "Book" }] } : s));
    const r = await resolve(async () => snap);
    expect(r.html).not.toContain("evil.example");
  });

  it("rolls back: after an earlier version is published again, sends use it", async () => {
    let published = owned("Version five wording", 5);
    const read: SnapshotReader = async () => published;
    expect((await resolve(read)).subject).toContain("Version five wording");
    published = owned("Version three wording", 7);
    const r = await resolve(read);
    expect(r.subject).toContain("Version three wording");
    expect(r).toMatchObject({ version: 7 });
  });

  it("renders one consistent version even when a publish lands during the send", async () => {
    let store = owned("Before the publish", 8);
    const read = vi.fn<SnapshotReader>(async () => {
      const snapshot = structuredClone(store);
      store = owned("After the publish", 9);
      return snapshot;
    });
    const r = await resolve(read);
    expect(read).toHaveBeenCalledTimes(1);
    expect(r.subject).toContain("Before the publish");
    expect(r).toMatchObject({ version: 8 });
    expect((await resolve(read)).subject).toContain("After the publish");
  });

  it("reads activation per studio on every send, never carried from one studio to the next", async () => {
    const read = vi.fn<SnapshotReader>(async (studioId) => (studioId === "studio-a" ? owned("Studio A wording") : inactive));
    const a = await resolve(read, "studio-a");
    const b = await resolve(read, "studio-b");
    const a2 = await resolve(read, "studio-a");
    expect(a.source).toBe("published");
    expect(b).toMatchObject({ source: "fallback", reason: "inactive" });
    expect(b.html).toBe(FALLBACK.html);
    expect(a2.source).toBe("published");
    expect(read.mock.calls.map((c) => c[0])).toEqual(["studio-a", "studio-b", "studio-a"]);
  });
});

describe("delivered templates carry the application's image origin", () => {
  it("a delivered botanical email includes its images, like the preview and the test send", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://app.example");
    try {
      const r = await resolve(async () => owned("An opening at our studio"));
      expect(r.source).toBe("published");
      expect(r.html).toContain("https://app.example/email/botanical-leaves.png");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("an origin that is not https leaves the images out", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "http://localhost:3000");
    try {
      const r = await resolve(async () => owned("An opening at our studio"));
      expect(r.html).not.toContain("/email/botanical-leaves.png");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
