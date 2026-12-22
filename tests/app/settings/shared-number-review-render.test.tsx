import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/simulator-actions", () => ({}));
import { SharedNumberReview } from "@/app/(app)/settings/integrations/text-messaging/SharedNumberReview";
import { TextSimulator } from "@/app/(app)/settings/integrations/text-messaging/TextSimulator";

const labels = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((b) => b[1]!.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'"));

describe("the simulator's controls", () => {
  it("Hone's review has one approval and one decline", () => {
    expect(labels(renderToStaticMarkup(<SharedNumberReview />))).toEqual(["Simulate Hone's approval", "Simulate a decline"]);
  });
  it("the text simulator lists every step and says what Hone never texts about", () => {
    const html = renderToStaticMarkup(<TextSimulator visits={[{ id: "visit-1", label: "Sam" }]} />);
    expect(labels(html)).toEqual([
      "Get the client's agreement page", "Send simulated text", "Fail this send", "Reply STOP", "Reply START", "Reply HELP",
      "Check another studio after STOP", "Invite the next person on your waitlist",
    ]);
    expect(html).toContain("Hone never texts about a cancellation");
  });
});
