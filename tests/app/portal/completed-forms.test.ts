import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PortalDocuments } from "@/app/portal/PortalDocuments";

vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(),
      error: null,
      data: table === "client_intake_forms"
        ? [{ id: "intake", submitted_at: "2026-03-20T23:30:00Z" }]
        : [{
          id: "consent", signed_at: "2026-03-20T21:15:00-04:00",
          template_title_snapshot: "Consent", template_version: 2, response: "yes",
        }],
    }),
  }),
}));

it("lists completed forms newest first with UTC dates and signed details", async () => {
  const html = renderToStaticMarkup(await PortalDocuments({ kind: "forms", studioId: "studio", clientId: "client" }));
  expect(Array.from(html.matchAll(/aria-label="([^"]+)"/g), match => match[1])).toEqual([
    "Download Consent · v2 · yes from Mar 21, 2026 as PDF",
    "Download Health intake from Mar 20, 2026 as PDF",
  ]);
  expect(html).toContain("Mar 21, 2026 UTC");
  expect(html).toContain("Mar 20, 2026 UTC");
});
