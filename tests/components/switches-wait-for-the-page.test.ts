// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => ({ calls: [] as unknown[][] }));
const action = (name: string) => async (...args: unknown[]) => { saved.calls.push([name, ...args]); return { ok: true }; };
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/settings", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/(app)/settings/studio/actions", () => ({ setClientSelfServiceAction: action("self-service") }));
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({ uploadTreatmentImageAction: action("photo") }));

const { ClientSelfServiceForm } = await import("@/app/(app)/settings/studio/ClientSelfServiceForm");
const { PhotoUploadForm } = await import("@/app/(app)/clients/[id]/images/PhotoUploadForm");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | null = null;
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.replaceChildren(); saved.calls = []; });

function drawnByTheServer(page: ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  host.innerHTML = renderToString(page);
  return { host, start: () => act(async () => { root = hydrateRoot(host, page); }) };
}

it("a switch takes no tap before the page works, then shows what is saved, and the first real tap is saved", async () => {
  const { host, start } = drawnByTheServer(createElement(ClientSelfServiceForm, { initial: { cancellation: true, reschedule: false } }));
  const box = host.querySelector<HTMLInputElement>("input[type=checkbox]")!;
  const before = box.defaultChecked;
  expect(box.closest("[inert]"), "drawn by the server").not.toBeNull();
  box.checked = !before; // what a browser puts back after Back or a reload
  await start();
  expect(box.closest("[inert]")).toBeNull();
  expect(box.checked).toBe(before);
  expect(saved.calls).toEqual([]);
  await act(async () => box.click());
  expect(box.checked).toBe(!before);
  expect(saved.calls).toHaveLength(1);
});

it("a photo's title and note show what the form holds, not what the browser put back", async () => {
  const { host, start } = drawnByTheServer(createElement(PhotoUploadForm, { clientId: "client" }));
  const note = host.querySelector("textarea")!;
  note.value = "from an earlier visit";
  expect(note.closest("[inert]")).not.toBeNull();
  await start();
  expect([note.closest("[inert]"), note.value]).toEqual([null, ""]);
});
