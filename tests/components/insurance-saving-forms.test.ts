// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const m = vi.hoisted(() => ({ refresh: vi.fn(), start: vi.fn(), step: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: m.refresh, push: vi.fn() }) }));
vi.mock("@/app/(app)/insurance/actions", () => ({ startDocumentAction: m.start, finishDocumentAction: vi.fn(), recordChecksAction: vi.fn(), removeDocumentAction: vi.fn(), saveInsuranceAction: vi.fn() }));
vi.mock("@/app/(app)/insurance/claim-actions", () => ({ claimStepAction: m.step }));

import { ClaimSteps } from "@/components/insurance/claim-forms";
import { UploadForm } from "@/components/insurance/client-forms";
import { KeepSaved, SaveForm } from "@/components/insurance/save-form";

let root: Root; let host: HTMLElement;
beforeEach(() => { vi.clearAllMocks(); host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const render = (el: ReturnType<typeof h>) => act(async () => root.render(el));
const selects = () => [...host.querySelectorAll("select")];
const choose = (el: HTMLSelectElement, value: string) => act(async () => { el.value = value; el.dispatchEvent(new Event("change", { bubbles: true })); });
const submit = () => act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);

it("a letter goes to the approval that was added after the page opened", async () => {
  const upload = (cases: { id: string; label: string }[], approvals: { id: string; case_id: string; label: string }[]) => h(UploadForm, { clientId: "client-1", cases, approvals });
  await render(upload([], []));
  expect(selects()[1].value).toBe("client");
  await render(upload([{ id: "case-1", label: "Fictional Life" }], [{ id: "ap-1", case_id: "case-1", label: "Approval AP-1" }]));
  expect(selects()[1].value).toBe("case-1");
  await choose(selects()[0], "approval");
  expect(selects()[1].value).toBe("ap-1");

  m.start.mockResolvedValue({ ok: false, error: "stop here" });
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [new File(["%PDF"], "letter.pdf", { type: "application/pdf" })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await submit();
  expect(m.start).toHaveBeenCalledWith(expect.objectContaining({ kind: "approval", caseId: "case-1", approvalId: "ap-1" }));
});

it("with two approvals somebody has to say which one the letter is for", async () => {
  await render(h(UploadForm, { clientId: "client-1", cases: [{ id: "case-1", label: "Fictional Life" }], approvals: [{ id: "ap-1", case_id: "case-1", label: "Approval AP-1" }, { id: "ap-2", case_id: "case-1", label: "Approval AP-2" }] }));
  await choose(selects()[0], "approval");
  expect(selects()[1].value).toBe("");
  expect(selects()[1].required).toBe(true);
  await choose(selects()[1], "client");
  expect(selects()[1].value).toBe("client");
});

it("the answer stays when a form is built again after its own save", async () => {
  const page = (revision: number) => h(KeepSaved, null, h(SaveForm, { key: revision, onSave: async () => ({ ok: true as const }), children: null }));
  await render(page(1));
  await submit();
  await render(page(2));
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Saved");
});

it("a claim's step stays closed to a second click until the new version is on the page", async () => {
  m.step.mockResolvedValue({ ok: true, claim: "claim-1" });
  const steps = (revision: number) => h(ClaimSteps, { key: revision, claim: { id: "claim-1", revision }, steps: revision === 5 ? ["denied", "corrected"] : ["corrected"], today: "2026-12-26", submitBy: "office_ally", share: null });
  await render(steps(5));
  await act(async () => button("Denied")!.click());
  const reason = host.querySelector("textarea")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(reason, "The referral is missing"); reason.dispatchEvent(new Event("input", { bubbles: true })); });
  await submit();
  expect(m.refresh).toHaveBeenCalled();
  expect(button("Correct and send again")).toBeUndefined();
  await render(steps(6));
  expect(button("Correct and send again")).toBeDefined();
});
