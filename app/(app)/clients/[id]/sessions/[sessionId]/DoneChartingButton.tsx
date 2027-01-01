"use client";

import { useRef, useState, useTransition, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Presence } from "@/components/motion/presence";
import { Button } from "@/components/ui/button";
import { useDialogKeyboard } from "@/components/use-dialog-keyboard";
import { usePressGuard } from "@/components/use-press-guard";

type MarkResult = { ok: boolean; error?: string };

type Props = {
  sessionId: string;
  doneHref: string;
  aftercareExplained: boolean;
  markAction: (formData: FormData) => Promise<MarkResult>;
  completeAction?: (fd: FormData) => Promise<MarkResult>;
  clientId?: string;
  label?: string;
  beforeDone?: () => Promise<string | null>;
  openBlock?: boolean;
};

export function DoneChartingButton({
  sessionId,
  doneHref,
  aftercareExplained,
  markAction,
  label = "Done charting",
  beforeDone,
  openBlock = false,
  completeAction,
  clientId,
}: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [asked, setAsked] = useState(false);
  const [askingToSave, setAskingToSave] = useState<boolean | null>(null);
  const savePress = usePressGuard(askingToSave ? "Save & finish" : "", false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);

  const openerRef = useRef<HTMLButtonElement | null>(null);

  function close() {
    setOpen(false);
    requestAnimationFrame(() => openerRef.current?.focus());
  }

  const { panelRef } = useDialogKeyboard<HTMLDivElement>({
    open,
    busy: false,
    onClose: close,
  });

  const finishing = useRef(false);
  function proceed() {
    if (!completeAction) {
      router.push(doneHref);
      return;
    }
    if (finishing.current) return;
    finishing.current = true;
    startTransition(async () => {
      const fd = new FormData();
      fd.set("session_id", sessionId);
      fd.set("client_id", clientId ?? "");
      const fallback = "Could not confirm chart completion. Check the chart before trying again.";
      try {
        const result = await completeAction(fd);
        if (result.ok) {
          router.push(doneHref);
          return;
        }
        setNotice(result.error ?? fallback);
      } catch {
        setNotice(fallback);
      }
      finishing.current = false;
      close();
    });
  }

  function onDoneClick(e: MouseEvent<HTMLButtonElement>) {
    openerRef.current = e.currentTarget;
    setNotice(null);
    if (openBlock) setAskingToSave(true);
    else saveThenAsk();
  }

  function saveThenAsk() {
    startTransition(async () => {
      const held = beforeDone ? await beforeDone() : null;
      if (held) {
        setNotice(held);
        return;
      }
      if (aftercareExplained) {
        proceed();
        return;
      }
      setError(null);
      setAsked(true);
      setOpen(true);
    });
  }

  function markThenProceed() {
    setError(null);
    const fd = new FormData();
    fd.set("session_id", sessionId);
    fd.set("explained", "true");
    startTransition(async () => {
      const res = await markAction(fd);
      if (res.ok) {
        proceed();
      } else {
        setError(res.error ?? "Could not save. You can continue without marking.");
      }
    });
  }

  return (
    <>
      <Button type="button" variant="primary" onClick={onDoneClick} pending={pending && !open} busyLabel="Saving…">
        {label}
      </Button>
      {notice && <p role="alert" className="text-xs text-red-700 dark:text-red-400">{notice}</p>}

      {askingToSave !== null && createPortal(
        <ConfirmDialog
          open={askingToSave}
          title="Save your open block?"
          description="This treatment is not saved yet. Keep editing, or save it and finish the chart."
          cancelLabel="Keep editing"
          confirmLabel="Save & finish"
          confirmProps={savePress.buttonProps}
          onConfirm={() => {
            if (!savePress.accepts()) return;
            setAskingToSave(false);
            saveThenAsk();
          }}
          onCancel={() => setAskingToSave(false)}
        />,
        document.body,
      )}
      {asked && createPortal(
        <Presence open={open} returnFocus={false}>
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Aftercare not marked"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <button
            type="button"
            aria-label="Close"
            onClick={close}
            data-motion="backdrop"
            className="absolute inset-0 bg-black/40"
          />
          <div
            ref={panelRef}
            tabIndex={-1}
            data-motion="panel"
            className="relative z-10 flex w-full max-w-sm flex-col gap-4 rounded-2xl bg-surface p-6 shadow-xl outline-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-col gap-1">
              <h2 className="text-base font-semibold">Aftercare not marked</h2>
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                You can continue, but this session does not show that aftercare
                and risks were explained.
              </p>
            </div>

            {error && (
              <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
            )}

            <div className="flex flex-col gap-2">
              <Button
                type="button"
                variant="primary"
                pending={pending}
                busyLabel="Marking…"
                onClick={markThenProceed}
              >
                Mark aftercare explained
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={pending}
                onClick={proceed}
              >
                Continue without marking
              </Button>
            </div>
          </div>
        </div>
        </Presence>,
        document.body,
      )}
    </>
  );
}
