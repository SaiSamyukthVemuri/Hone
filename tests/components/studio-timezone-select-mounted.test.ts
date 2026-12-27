// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
const browser = vi.hoisted(() => ({ zone: "Asia/Kolkata" as string | null }));
vi.mock("@/lib/studios/browser-timezone", () => ({ browserTimezone: () => browser.zone }));
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { StudioTimezoneSelect } = await import("@/components/studio-timezone-select");
const { timezoneOptions } = await import("@/lib/studios/timezone-labels");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  browser.zone = "Asia/Kolkata";
});

async function mount(options: string[], current: string | null): Promise<HTMLFormElement> {
  host = document.createElement("div");
  document.body.appendChild(host);
  const form = document.createElement("form");
  host.appendChild(form);
  root = createRoot(form);
  await act(async () => {
    root!.render(
      createElement(StudioTimezoneSelect, {
        id: "tz",
        name: "timezone",
        options: timezoneOptions(options),
        current,
        suggestBrowserTimezone: true,
      }),
    );
  });
  return form;
}

function suggestion(): HTMLButtonElement | undefined {
  return [...document.querySelectorAll("button")].find((b) => /browser/i.test(b.textContent ?? ""));
}

describe("the browser-timezone suggestion", () => {
  it("is offered when the browser spells the zone the modern way and the list the legacy way", async () => {
    await mount(["UTC", "Asia/Calcutta", "Europe/London"], "Europe/London");
    expect(suggestion()?.textContent).toContain("Asia/Kolkata");
  });

  it("selects the listed zone and tells the form it changed, so the unsaved-changes guard sees it", async () => {
    const form = await mount(["UTC", "Asia/Calcutta", "Europe/London"], "Europe/London");
    const seen: string[] = [];
    const record = () => seen.push(String(new FormData(form).get("timezone")));
    form.addEventListener("change", record);
    form.addEventListener("input", record);
    await act(async () => {
      suggestion()!.click();
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.at(-1)).toBe("Asia/Calcutta");
    expect((form.querySelector("select") as HTMLSelectElement).value).toBe("Asia/Calcutta");
  });

  it("fires a bubbling change carrying the new value when the browser zone is listed exactly", async () => {
    browser.zone = "UTC";
    const form = await mount(["UTC", "Europe/London"], "Europe/London");
    const seen: string[] = [];
    form.addEventListener("change", () => seen.push(String(new FormData(form).get("timezone"))));
    await act(async () => {
      suggestion()!.click();
    });
    expect(seen).toContain("UTC");
  });

  it("is not offered when the browser zone is not in the list", async () => {
    browser.zone = "America/Toronto";
    await mount(["UTC", "Europe/London"], "Europe/London");
    expect(suggestion()).toBeUndefined();
  });
});

it("updates the same live region on a zone change and clears it on return", async () => {
  const form = await mount(["America/Toronto", "America/Vancouver"], "America/Toronto");
  const region = form.querySelector('[data-timezone-change-status][role="status"]');
  expect(region?.textContent).toBe("");
  const select = form.querySelector("select")!;
  for (const zone of ["America/Vancouver", "America/Toronto"]) {
    await act(async () => {
      select.value = zone;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(form.querySelector("[data-timezone-change-status]")).toBe(region);
    expect(Boolean(region?.textContent)).toBe(zone !== "America/Toronto");
  }
});
