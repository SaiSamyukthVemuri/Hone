"use client";
import { useEffect, useRef, useState } from "react";
import { absorbUnconfirmedResponse } from "@/lib/reliability/server-action-transport";
import Link from "next/link";
import { useBotCheck } from "@/components/auth/useBotCheck";
import { SignupFrame } from "@/components/billing/signup-frame";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { Option, OptionGroup } from "@/components/ui/option";
import { startOwnerSignIn, confirmOwnerCode } from "./actions";
import { EMAIL_CODE_FIELD, EMAIL_CODE_WORDS } from "@/lib/auth/email-code";
import { PLUS_TAX } from "@/lib/marketing/content";
import { PLAN_KEYS, planPriceLabel, PLANS, teamAllowance, type PlanKey } from "@/lib/subscriptions/plans";

export const RESEND_WAIT_SECONDS = 60;
export const LINK_NOT_USABLE_MESSAGE = "That link has expired or was already used. Ask for a new code and type it here.";

export function SignupForm({
  plan: initialPlan,
  mode = initialPlan ? "start" : "signin",
  google = true,
  linkRefused = false,
  botCheckKey,
}: {
  plan: PlanKey | null;
  mode?: "start" | "signin";
  google?: boolean;
  linkRefused?: boolean;
  botCheckKey?: string | null;
}) {
  const starting = mode === "start";
  const [plan, setPlan] = useState<PlanKey | null>(starting ? initialPlan : null);
  const [choosing, setChoosing] = useState(starting && !initialPlan);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const signingIn = useRef(false);
  const [busy, setBusy] = useState<"google" | "email" | "code" | null>(null);
  const [message, setMessage] = useState(linkRefused ? LINK_NOT_USABLE_MESSAGE : "");
  const [wait, setWait] = useState(0);
  const { botCheck, takeToken } = useBotCheck(botCheckKey);
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);
  async function submit(method: "google" | "email" | "code") {
    if (busy !== null || signingIn.current) return;
    if (starting && !plan) {
      setChoosing(true);
      setMessage("Choose Solo or Studio to continue.");
      return;
    }
    signingIn.current = true;
    setBusy(method);
    setMessage("");
    try {
      const botToken = method === "email" ? await takeToken() : undefined;
      const result =
        method === "code"
          ? await confirmOwnerCode(plan ?? "signin", email, code.trim())
          : await startOwnerSignIn(
              plan ?? "signin",
              method === "email" ? email : undefined,
              ...(botToken ? [botToken] : []),
            );
      if (!result.ok) setMessage(result.error);
      else if (result.destination) window.location.assign(result.destination);
      else {
        setSent(true);
        setCode("");
        setWait(RESEND_WAIT_SECONDS);
        setMessage(`Check your email for your ${EMAIL_CODE_WORDS}. Only the newest code works.`);
      }
    } catch (error) {
      absorbUnconfirmedResponse(error);
      setMessage("We couldn’t reach Hone. Try again.");
    } finally {
      signingIn.current = false;
      setBusy(null);
    }
  }
  return (
    <SignupFrame
      step={starting ? 1 : undefined}
      title={starting ? "Start your studio" : "Sign in to your studio"}
      footer={
        <p>
          Hone’s{" "}
          <Link href="/terms" className="underline">
            Terms of Service
          </Link>{" "}
          and{" "}
          <Link href="/privacy" className="underline">
            Privacy Policy
          </Link>{" "}
          apply.
        </p>
      }
    >
      {starting && plan && !choosing && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface py-3 pl-4 pr-2">
          <div className="grid gap-0.5">
            <strong className="text-sm font-semibold">
              {PLANS[plan].label}, {planPriceLabel(plan)}
            </strong>
            <p className="text-xs text-fg-muted">{teamAllowance(plan)}, {PLUS_TAX}</p>
          </div>
          <Button variant="quiet" size="sm" className="shrink-0 whitespace-nowrap" disabled={busy !== null} onClick={() => setChoosing(true)}>
            Change plan
          </Button>
        </div>
      )}
      {starting && choosing && (
        <OptionGroup legend="Choose your plan">
          {PLAN_KEYS.map((key) => (
            <Option
              key={key}
              kind="radio"
              name="plan"
              value={key}
              checked={plan === key}
              disabled={busy !== null}
              onChange={() => {
                setPlan(key);
                setChoosing(false);
                setMessage("");
              }}
              label={`${PLANS[key].label}, ${planPriceLabel(key)}`}
              description={teamAllowance(key)}
            />
          ))}
        </OptionGroup>
      )}
      <div className="grid gap-4">
        {google && (
          <>
            <Button fullWidth disabled={busy !== null} pending={busy === "google"} onClick={() => submit("google")}>
              Continue with Google
            </Button>
            <div className="flex items-center gap-3 text-xs text-fg-muted">
              <span aria-hidden="true" className="h-px flex-1 bg-line" />
              or
              <span aria-hidden="true" className="h-px flex-1 bg-line" />
            </div>
          </>
        )}
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(sent ? "code" : "email");
          }}
        >
          <FieldLabel label="Email address">
            <input
              className={fieldControlClass({ className: "read-only:bg-surface-sunken" })}
              type="email"
              autoComplete="email"
              required
              readOnly={sent || busy !== null}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </FieldLabel>
          {sent && (
            <FieldLabel label="Email code">
              <input
                className={fieldControlClass({ className: "tabular-nums tracking-[0.2em]" })}
                {...EMAIL_CODE_FIELD}
                autoFocus
                required
                readOnly={busy !== null}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </FieldLabel>
          )}
          {botCheck}
          <Button type="submit" variant="primary" fullWidth disabled={busy !== null} pending={busy === "code" || (busy === "email" && !sent)}>
            {sent ? "Continue" : "Send me a code"}
          </Button>
          {sent && (
            <div className="flex flex-wrap justify-between gap-2">
              <Button variant="quiet" size="sm" disabled={busy !== null || wait > 0} onClick={() => submit("email")}>
                <span className="tabular-nums">{wait > 0 ? `Resend code in ${wait} s` : "Resend code"}</span>
              </Button>
              <Button
                variant="quiet"
                size="sm"
                disabled={busy !== null}
                onClick={() => {
                  setSent(false);
                  setCode("");
                  setMessage("");
                }}
              >
                Change email
              </Button>
            </div>
          )}
        </form>
        <p role="status" className="text-sm empty:hidden">{message}</p>
        {sent && (
          <p className="text-sm text-fg-muted">
            No email after a few minutes? Look in your spam folder and check the address above, or write to{" "}
            <a href="mailto:hello@hone.care" className="underline">
              hello@hone.care
            </a>
            .
          </p>
        )}
      </div>
    </SignupFrame>
  );
}
