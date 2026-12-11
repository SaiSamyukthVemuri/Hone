// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
const browser = vi.hoisted(() => ({ zone: "America/Toronto" as string | null }));
vi.mock("@/lib/studios/browser-timezone", () => ({ browserTimezone: () => browser.zone }));
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { StudioTimezoneSelect } = await import("@/components/studio-timezone-select");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ZONES = ["UTC", "America/Toronto", "America/New_York", "America/Los_Angeles", "Asia/Calcutta", "Europe/London", "Europe/Paris"];

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  browser.zone = "America/Toronto";
});

async function mount(props: { current: string | null; suggestBrowserTimezone?: boolean }): Promise<HTMLFormElement> {
  host = document.createElement("div");
  document.body.appendChild(host);
  const form = document.createElement("form");
  host.appendChild(form);
  root = createRoot(form);
  await act(async () => {
    root!.render(createElement(StudioTimezoneSelect, { id: "tz", name: "timezone", options: ZONES, ...props }));
  });
  return form;
}

const select = () => document.querySelector("select") as HTMLSelectElement;
const search = () => document.querySelector('input[type="search"]') as HTMLInputElement | null;
const shown = () => [...select().options].filter((o) => o.value !== "").map((o) => o.value);
const suggestion = () => [...document.querySelectorAll("button")].find((b) => /browser/i.test(b.textContent ?? ""));

async function type(text: string) {
  const input = search()!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function choose(value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    setter.call(select(), value);
    select().dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("admin studio creation (no saved zone, no suggestion)", () => {
  it("selects nothing by default and requires a choice", async () => {
    const form = await mount({ current: null });
    expect(select().value).toBe("");
    expect(select().required).toBe(true);
    expect(form.checkValidity()).toBe(false);
    expect(new FormData(form).get("timezone") ?? "").toBe("");
  });

  it("offers no browser suggestion, even when the browser's zone is listed", async () => {
    await mount({ current: null });
    expect(suggestion()).toBeUndefined();
    expect(select().value).toBe("");
  });

  it("lists every supported zone it was given", async () => {
    await mount({ current: null });
    expect(shown()).toEqual(ZONES);
  });
});

describe("the picker everywhere", () => {
  it("shows friendly names and submits the IANA identifier", async () => {
    const form = await mount({ current: null });
    const toronto = [...select().options].find((o) => o.value === "America/Toronto")!;
    expect(toronto.textContent).toContain("Eastern Time, Toronto");
    await choose("America/Toronto");
    expect(new FormData(form).get("timezone")).toBe("America/Toronto");
    expect(form.checkValidity()).toBe(true);
  });

  it("searches by city", async () => {
    await mount({ current: null });
    await type("kolkata");
    expect(shown()).toEqual(["Asia/Calcutta"]);
  });

  it("searches by abbreviation and by region", async () => {
    await mount({ current: null });
    await type("PST");
    expect(shown()).toEqual(["America/Los_Angeles"]);
    await type("europe");
    expect(shown()).toEqual(["Europe/London", "Europe/Paris"]);
  });

  it("says so when nothing matches", async () => {
    await mount({ current: null });
    await type("atlantis");
    expect(shown()).toEqual([]);
    expect(document.body.textContent).toMatch(/No timezone matches/);
  });

  it("the search box is never submitted and Enter in it does not submit the form", async () => {
    const form = await mount({ current: null });
    const submitted = vi.fn((e: Event) => e.preventDefault());
    form.addEventListener("submit", submitted);
    await type("toronto");
    expect(search()!.name).toBe("");
    expect([...new FormData(form).keys()]).toEqual(["timezone"]);
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    search()!.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
  });
});

describe("studio settings (saved zone)", () => {
  it("keeps the saved zone selected, even while a search hides it", async () => {
    const form = await mount({ current: "Europe/London" });
    expect(select().value).toBe("Europe/London");
    await type("toronto");
    expect(shown()).toContain("Europe/London");
    expect(new FormData(form).get("timezone")).toBe("Europe/London");
  });

  it("still shows the existing-appointments warning when the zone changes", async () => {
    await mount({ current: "Europe/London" });
    expect(document.body.textContent).not.toMatch(/Existing appointments keep their exact moment/);
    await choose("America/Toronto");
    expect(document.body.textContent).toMatch(/Existing appointments keep their exact moment/);
  });

  it("a user's choice reaches the form as a change, so the unsaved-changes guard sees it", async () => {
    const form = await mount({ current: "Europe/London" });
    const seen: string[] = [];
    form.addEventListener("change", () => seen.push(String(new FormData(form).get("timezone"))));
    await choose("America/Toronto");
    expect(seen.at(-1)).toBe("America/Toronto");
  });
});

describe("the browser suggestion is opt-in", () => {
  it("is offered only when a caller turns it on", async () => {
    await mount({ current: "Europe/London", suggestBrowserTimezone: true });
    expect(suggestion()?.textContent).toContain("Toronto");
  });

  it("neither admin creation nor studio settings turns it on", () => {
    for (const file of ["app/admin/studios/new/page.tsx", "app/(app)/settings/booking/BookingView.tsx"]) {
      const src = readFileSync(file, "utf8");
      expect(src).toContain("StudioTimezoneSelect");
      expect(src).not.toMatch(/suggestBrowserTimezone(?!=\{false\})/);
    }
  });
});
