import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
const { publicBookFormSurface } = await import("@/lib/booking/new-client-admission");
const ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const MODES = ["open", "waitlist", "closed", "unknown"] as const;
const COUNTS = [0, 3] as const;
const TYPES = ["new", "existing", null] as const;
describe("the full cross-product: 4 modes x {0,3} services x {new, existing, unchosen}", () => {
  const seen = new Set<string>();
  for (const clientType of TYPES) {
    for (const mode of MODES) {
      for (const servicesCount of COUNTS) {
        for (const structurallyBookable of [true, false]) {
          it(`${clientType ?? "unchosen"} / ${mode} / ${servicesCount} services / ${structurallyBookable ? "ready" : "unready"}`, () => {
            const surface = publicBookFormSurface({ clientType, newClientAdmission: mode, servicesCount, structurallyBookable });
            seen.add(`${clientType}:${mode}:${servicesCount}:${structurallyBookable}`);
            if (clientType == null) {
              expect(surface).toBe("chooser");
              return;
            }
            if (clientType === "existing") {
              expect(surface).toBe(
                servicesCount === 0
                  ? "existing_no_services"
                  : structurallyBookable
                    ? "existing_portal"
                    : "existing_unavailable",
              );
              return;
            }
            expect(surface).toBe(
              mode === "closed"
                ? "closed_notice"
                : mode === "unknown"
                  ? "unknown_notice"
                  : mode === "waitlist"
                    ? "waitlist_journey"
                    : servicesCount === 0
                      ? "no_services_notice"
                      : "booking_form",
            );
          });
        }
      }
    }
  }
  it("covers every cell — 3 x 4 x 2 x 2 = 48, none omitted", () => {
    expect(seen.size, "a cell was dropped, and the dropped cell is where bugs live").toBe(48);
  });
});
describe("the component takes this decision rather than re-deriving it", () => {
  const FORM = read("app/book/[slug]/PublicBookForm.tsx");
  it("no longer returns on services.length BEFORE a client type exists", () => {
    const chooserAt = FORM.indexOf('surface === "chooser"');
    const head = FORM.slice(0, chooserAt);
    expect(chooserAt).toBeGreaterThan(-1);
    expect(head).not.toMatch(/\n  if \(services\.length === 0\) \{/);
  });
  it("the shared notice is used by BOTH surviving zero-services paths", () => {
    expect(FORM).toContain("const noServicesNotice = (");
    expect(FORM.match(/return noServicesNotice;/g) ?? []).toHaveLength(2);
  });
});
