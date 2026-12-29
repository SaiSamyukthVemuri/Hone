// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import { useSubmissionId } from "@/components/use-submission-id";
import { submissionId } from "@/lib/actions/submission";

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
