"use client";

import { useState, useTransition } from "react";
import { useUnsavedChangesGuard } from "@/components/settings/unsaved-changes";

import { OnlyOnceStarted } from "@/components/forms/only-once-started";
import { Button } from "@/components/ui/button";
import { SuccessCheck } from "@/components/ui/success-check";

type Result = { ok: true; last4?: string | null } | { ok: false; error: string };
type Action = (formData: FormData) => Promise<Result>;

type Current = {
  enabled: boolean;
  browserTagId: string | null;
  testEventCode: string | null;
  tokenLast4: string | null;
  tokenStatus: string;
};

export function TrackingProviderForm({
  provider,
  providerLabel,
  current,
  saveAction,
  clearTokenAction,
}: {
  provider: string;
  providerLabel: string;
  current: Current | null;
  saveAction: Action;
  clearTokenAction: Action;
}) {
  const [enabled, setEnabled] = useState(current?.enabled ?? false);
  const [pixelId, setPixelId] = useState(current?.browserTagId ?? "");
  const [testCode, setTestCode] = useState(current?.testEventCode ?? "");
  const [token, setToken] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState({
    enabled: current?.enabled ?? false,
    pixelId: current?.browserTagId ?? "",
    testCode: current?.testEventCode ?? "",
  });
  useUnsavedChangesGuard(
    `tracking-${provider}`,
    enabled !== saved.enabled ||
      pixelId !== saved.pixelId ||
      testCode !== saved.testCode ||
      token !== "",
  );
  const [pending, start] = useTransition();

  const hasToken = current?.tokenStatus === "active" && !!current?.tokenLast4;

  function save() {
    setMsg(null);
    setErr(null);
    const fd = new FormData();
    fd.set("provider", provider);
    fd.set("browser_tag_id", pixelId.trim());
    fd.set("test_event_code", testCode.trim());
    fd.set("enabled", enabled ? "true" : "false");
    if (token.trim()) fd.set("token", token.trim());
    const sent = { enabled, pixelId: pixelId.trim(), testCode: testCode.trim() };
    const sentRawPixel = pixelId;
    const sentRawTest = testCode;
    const sentRawToken = token;
    start(async () => {
      const r = await saveAction(fd);
      if (r.ok) {
        setToken((cur) => (cur === sentRawToken ? "" : cur));
        setPixelId((cur) => (cur === sentRawPixel ? sent.pixelId : cur));
        setTestCode((cur) => (cur === sentRawTest ? sent.testCode : cur));
        setSaved(sent);
        setMsg(hasToken && sentRawToken.trim() ? "Saved. Token rotated." : "Saved.");
      } else setErr(r.error);
    });
  }

  function removeToken() {
    setMsg(null);
    setErr(null);
    const fd = new FormData();
    fd.set("provider", provider);
    start(async () => {
      const r = await clearTokenAction(fd);
      if (r.ok) {
        setEnabled(false);
        setSaved((s) => ({ ...s, enabled: false }));
        setMsg("Token removed. Provider disabled.");
      } else setErr(r.error);
    });
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">{providerLabel}</h3>
        <span className="text-xs text-neutral-500">
          {hasToken ? `Token •••• ${current!.tokenLast4}` : "No token"}
        </span>
      </div>

      <OnlyOnceStarted>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Pixel / Dataset ID</span>
        <input
          value={pixelId}
          onChange={(e) => setPixelId(e.target.value)}
          placeholder="e.g. 1234567890"
          className="max-w-[24rem] rounded-md border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
        />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">
          Conversions API token {hasToken ? "(leave blank to keep, or paste to rotate)" : ""}
        </span>
        <input
          type="password"
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={hasToken ? "•••• (unchanged)" : "Paste your CAPI token"}
          className="max-w-[24rem] rounded-md border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
        />
        <span className="text-xs text-neutral-500">
          Stored encrypted; only the last 4 characters are ever shown.
        </span>
      </label>

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Test event code (optional)</span>
        <input
          value={testCode}
          onChange={(e) => setTestCode(e.target.value)}
          placeholder="TEST12345"
          className="max-w-[24rem] rounded-md border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
        />
      </label>

      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-accent"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        <span>Enable sending booking conversions to this provider</span>
      </label>
      </OnlyOnceStarted>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={save} pending={pending}>
          Save
        </Button>
        {hasToken && (
          <Button
            variant="danger"
            onClick={removeToken}
            disabled={pending}
          >
            Remove token
          </Button>
        )}
        {msg && <span role="status" className="flex items-center gap-1.5 text-sm text-success-fg"><SuccessCheck size="sm" />{msg}</span>}
        {err && <span role="alert" className="text-sm text-danger-fg">{err}</span>}
      </div>
    </div>
  );
}
