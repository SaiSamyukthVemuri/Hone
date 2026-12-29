// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import { useSubmissionId } from "@/components/use-submission-id";
import { submissionId } from "@/lib/actions/submission";
import { ServiceOrderList, ServiceSaveForm } from "@/app/(app)/settings/services/ServiceOrderList";

vi.mock("@/app/(app)/settings/services/actions", () => ({ moveServiceAction: vi.fn() }));

it("keeps a form identity across retries and ignores late completions after the next submission starts", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let submit!: ReturnType<typeof useSubmissionId>;
  function Form() {
    submit = useSubmissionId();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(() => root.render(createElement(Form)));
    const a = new FormData();
    const b = new FormData();
    const forms = [a, b];
    const [first, late] = await replayPair(async () => submit(forms.shift()!));
    await act(() => root.render(createElement(Form)));
    const retried = new FormData();
    submit(retried);
    expect(retried.get("submission_id")).toBe(a.get("submission_id"));
    expect(a.get("submission_id")).toBeTruthy();
    expect(b.get("submission_id")).toBe(a.get("submission_id"));
    first();
    const c = new FormData();
    submit(c);
    late();
    const retry = new FormData();
    submit(retry);
    expect(c.get("submission_id")).not.toBe(a.get("submission_id"));
    expect(retry.get("submission_id")).toBe(c.get("submission_id"));
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("scopes a retry to the actor, studio and operation even when the payload changes", () => {
  const fd = new FormData();
  const key = () => submissionId(fd, "reply", "studio", "author");
  expect(key()).toBeUndefined();
  fd.set("body", "First");
  fd.set("submission_id", crypto.randomUUID());
  const id = key();
  expect(id).toBeTruthy();
  fd.delete("body");
  fd.set("body", "First");
  fd.set("$ACTION_ID_test", "transport");
  expect(key()).toBe(id);
  expect(submissionId(fd, "reply", "other", "author")).not.toBe(id);
  expect(submissionId(fd, "reply", "studio", "other")).not.toBe(id);
  expect(submissionId(fd, "note", "studio", "author")).not.toBe(id);
  fd.set("body", "Revised");
  expect(key()).toBe(id);
});

it("each tab preserves its own key across retries and rotates after success", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const tabs: ReturnType<typeof useSubmissionId>[] = [];
  const initial = crypto.randomUUID();
  function Tab({ index }: { index: number }) {
    tabs[index] = useSubmissionId(index === 0 ? initial : undefined);
    return null;
  }
  const roots = [0, 1].map(() => createRoot(document.createElement("div")));
  function submit(index: number) {
    const fd = new FormData();
    fd.set("name", "Consultation");
    const complete = tabs[index](fd);
    return { key: fd.get("submission_id"), complete };
  }
  try {
    await act(() => roots.forEach((root, index) => root.render(createElement(Tab, { index }))));
    const first = submit(0);
    const second = submit(1);
    expect(first.key).toBe(initial);
    expect(second.key).toBeTruthy();
    expect(second.key).not.toBe(initial);
    expect(submit(0).key).toBe(first.key);
    first.complete();
    expect(submit(0).key).not.toBe(first.key);
    expect(submit(1).key).toBe(second.key);
  } finally {
    await act(() => roots.forEach(root => root.unmount()));
    vi.unstubAllGlobals();
  }
});

it("rejects empty or ambiguous keys, even when the first key is valid", () => {
  const fd = new FormData();
  const key = () => submissionId(fd, "reply", "studio", "author");
  fd.set("submission_id", "  ");
  expect(key()).toBeUndefined();
  fd.set("submission_id", crypto.randomUUID());
  fd.append("submission_id", crypto.randomUUID());
  expect(key()).toBeUndefined();
});

it("native service creation and a hydrated retry share one key until a confirmed save", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const key = crypto.randomUUID();
  const keys: FormDataEntryValue[][] = [];
  const props: ComponentProps<typeof ServiceSaveForm> = {
    initialSubmissionId: key,
    title: "Add a service",
    children: createElement("input", { name: "name", defaultValue: "Consultation" }),
    saveAction: async data => {
      keys.push(data.getAll("submission_id"));
      if (keys.length === 1) throw new Error("Response lost");
      return { ok: true };
    },
  };
  try {
    await act(async () => root.render(createElement(ServiceSaveForm, props)));
    const form = host.querySelector("form")!;
    expect(new FormData(form).getAll("submission_id")).toEqual([key]);
    for (let i = 0; i < 3; i++) await act(async () => form.requestSubmit());
    expect(keys).toEqual([[key], [key], [expect.any(String)]]);
    expect(keys[2][0]).not.toBe(key);
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("rotates the service editor key across menu resets but reuses it after a lost response", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const key = crypto.randomUUID();
  const calls: string[] = [];
  const saved = new Map<string, string>();
  const props: ComponentProps<typeof ServiceSaveForm> = {
    initialSubmissionId: key,
    title: "Add a service",
    children: createElement("input", { name: "name" }),
    saveAction: async data => {
      const id = String(data.get("submission_id"));
      const name = String(data.get("name"));
      calls.push(id);
      if (saved.has(id) && saved.get(id) !== name) return { ok: false as const, error: "Already used" };
      saved.set(id, name);
      if (calls.length === 2) throw new Error("Lost response");
      return { ok: true as const };
    },
  };
  const editor = createElement(ServiceSaveForm, props);
  const form = () => host.querySelector("form")!;
  const current = () => new FormData(form()).get("submission_id");
  const submit = (name: string) => act(async () => {
    form().querySelector<HTMLInputElement>('[name="name"]')!.value = name;
    form().requestSubmit();
  });
  try {
    await act(() => root.render(createElement(ServiceOrderList, { rows: [], groups: [], createEditor: editor })));
    expect(current()).toBe(key);
    await submit("Consultation");
    const next = current();
    expect(next).toEqual(expect.any(String));
    expect(next).not.toBe(key);
    await submit("Treatment");
    expect(current()).toBe(next);
    await submit("Treatment");
    expect(calls).toEqual([key, next, next]);
    expect([...saved.values()]).toEqual(["Consultation", "Treatment"]);
    expect(host.querySelector('[data-testid="service-menu-notice"]')?.textContent).toBe("Added Treatment to your booking menu.");
    const third = current();
    expect(third).not.toBe(next);
    await act(() => host.querySelector<HTMLButtonElement>('[data-testid="discard-edits-new"]')!.click());
    expect(current()).not.toBe(third);
  } finally {
    await act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
