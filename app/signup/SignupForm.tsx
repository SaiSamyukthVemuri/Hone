"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useBotCheck } from "@/components/auth/useBotCheck";
import { startOwnerSignIn, confirmOwnerCode } from "./actions";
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
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(linkRefused ? LINK_NOT_USABLE_MESSAGE : "");
  const [wait, setWait] = useState(0);
  const { botCheck, takeToken } = useBotCheck(botCheckKey);
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);
  async function submit(method: "google" | "email" | "code") {
    if (starting && !plan) {
      setChoosing(true);
      setMessage("Choose Solo or Studio to continue.");
      return;
    }
    setBusy(true);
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
        setMessage("Check your email for your sign-in code. Only the newest code works.");
      }
    } catch {
      setMessage("We couldn’t reach Hone. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="mx-auto grid min-h-screen max-w-md content-center gap-5 px-6">
      <h1 className="text-3xl font-semibold">
        {starting ? "Start your studio" : "Sign in to your studio"}
      </h1>
      {starting && plan && !choosing && (
        <div>
          <strong>
            {PLANS[plan].label}, {planPriceLabel(plan)}
          </strong>
          <p>{PLUS_TAX}. {teamAllowance(plan)}</p>
          <button
            type="button"
            className="underline"
            disabled={busy}
            onClick={() => setChoosing(true)}
          >
            Change plan
          </button>
        </div>
      )}
      {starting && choosing && (
        <fieldset className="grid gap-2">
          <legend className="font-medium">Choose your plan</legend>
          {PLAN_KEYS.map((key) => (
            <label key={key} className="flex items-start gap-2 rounded border p-3">
              <input
                type="radio"
                name="plan"
                value={key}
                checked={plan === key}
                disabled={busy}
                onChange={() => {
                  setPlan(key);
                  setChoosing(false);
                  setMessage("");
                }}
              />
              <span>
                <strong>
                  {PLANS[key].label}, {planPriceLabel(key)}
                </strong>
                <span className="block text-sm">{PLUS_TAX}. {teamAllowance(key)}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {starting && (
        <p>
          Sign in, then pay with Stripe. You add your studio details after
          payment. Your subscription starts when you pay.
        </p>
      )}
      {google && (
        <button
          className="rounded border px-4 py-3"
          disabled={busy}
          onClick={() => submit("google")}
        >
          Continue with Google
        </button>
      )}
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(sent ? "code" : "email");
        }}
      >
        <label>
          Email address
          <input
            className="block w-full rounded border p-2"
            type="email"
            autoComplete="email"
            required
            readOnly={sent}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        {sent && (
          <label>
            Email code
            <input
              className="block w-full rounded border p-2"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              pattern="[0-9]{6,10}"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
        )}
        {botCheck}
        <button
          disabled={busy}
          className="rounded bg-neutral-900 px-4 py-3 text-white"
        >
          {sent ? "Continue" : "Send me a code"}
        </button>
        {sent && (
          <div className="flex gap-4">
            <button
              type="button"
              disabled={busy || wait > 0}
              className="tabular-nums disabled:opacity-60"
              onClick={() => submit("email")}
            >
              {wait > 0 ? `Resend code in ${wait} s` : "Resend code"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setSent(false);
                setCode("");
                setMessage("");
              }}
            >
              Change email
            </button>
          </div>
        )}
      </form>
      <p role="status">{message}</p>
      {sent && (
        <p className="text-sm">
          No email after a few minutes? Look in your spam folder and check the address above, or write to{" "}
          <a href="mailto:hello@hone.care" className="underline">
            hello@hone.care
          </a>
          .
        </p>
      )}
      <p className="text-sm">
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
    </main>
  );
}
