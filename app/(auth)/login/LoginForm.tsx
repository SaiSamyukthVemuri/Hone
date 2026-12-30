"use client";

import { useRef, useState } from "react";
import { absorbUnconfirmedResponse } from "@/lib/reliability/server-action-transport";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useBotCheck } from "@/components/auth/useBotCheck";
import { EMAIL_CODE_FIELD, EMAIL_CODE_WORDS } from "@/lib/auth/email-code";
import { requestPractitionerMagicLinkAction, verifyLoginCodeAction } from "./actions";
import { LEAF_CONTROL_PRESS } from "@/components/ui/control-base";

function loadGoogleClient() {
  return import("@/lib/supabase/client").catch(() => null);
}

const PALETTE = {
  bg: "#FAFAF7",
  ink: "#0A0A0A",
  muted: "#6B6B6B",
  rule: "#E5E2DA",
  hoverBg: "#F5F2EB",
} as const;

type Status =
  | { kind: "idle" }
  | { kind: "google" }
  | { kind: "sending" }
  | { kind: "verifying" }
  | { kind: "error"; message: string };

const CONFIRM_INVITED_EMAIL_MESSAGE =
  "Confirm that you're using the email address your studio invitation was sent to.";

// Security: one message whatever refused the sign-in, so the page never says whether an account exists.
export const SIGN_IN_REFUSED_MESSAGE =
  "We couldn't sign you in with that account. If you were invited, use the email address your invitation was sent to.";

export type LoginFormProps = { googleEnabled: boolean; codeEntryEnabled: boolean; signInRefused: boolean; botCheckKey?: string | null };

export default function LoginForm({ googleEnabled, codeEntryEnabled, signInRefused, botCheckKey }: LoginFormProps) {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [agreed, setAgreed] = useState(false);
  const [mode, setMode] = useState<"link" | "code">("link");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const { botCheck, takeToken } = useBotCheck(mode === "link" && sentTo === null ? botCheckKey : null);

  const signingIn = useRef(false);
  const isBusy =
    status.kind === "google" ||
    status.kind === "sending" ||
    status.kind === "verifying";
  const gateDisabled = isBusy || !agreed;

  function handleConnectionError(error: unknown) {
    unstable_rethrow(error);
    absorbUnconfirmedResponse(error);
    setStatus({ kind: "error", message: "We couldn’t reach Hone. Try again." });
  }

  async function handleGoogle() {
    if (isBusy || signingIn.current) return;
    if (!agreed) {
      setStatus({ kind: "error", message: CONFIRM_INVITED_EMAIL_MESSAGE });
      return;
    }
    signingIn.current = true;
    setStatus({ kind: "google" });
    try {
      const client = await loadGoogleClient();
      if (!client) {
        setStatus({ kind: "error", message: "Could not load Google sign-in. Try again." });
        return;
      }
      const supabase = client.createClient();
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
        },
      });
      if (error) {
        setStatus({ kind: "error", message: error.message });
      }
    } catch (error) {
      handleConnectionError(error);
    } finally {
      signingIn.current = false;
    }
  }

  async function handleMagicLink(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isBusy || signingIn.current) return;
    if (!agreed) {
      setStatus({ kind: "error", message: CONFIRM_INVITED_EMAIL_MESSAGE });
      return;
    }
    signingIn.current = true;
    setStatus({ kind: "sending" });

    try {
      const botToken = await takeToken();
      const result = await requestPractitionerMagicLinkAction(email, ...(botToken ? [botToken] : []));
      if (!result.ok) {
        setStatus({ kind: "error", message: result.error });
      } else {
        setStatus({ kind: "idle" });
        setCode("");
        setSentTo(email);
      }
    } catch (error) {
      handleConnectionError(error);
    } finally {
      signingIn.current = false;
    }
  }

  async function handleCode(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isBusy || signingIn.current) return;
    if (!agreed) {
      setStatus({ kind: "error", message: CONFIRM_INVITED_EMAIL_MESSAGE });
      return;
    }
    signingIn.current = true;
    setStatus({ kind: "verifying" });
    try {
      const result = await verifyLoginCodeAction(email, code);
      setStatus({ kind: "error", message: result.error });
    } catch (error) {
      handleConnectionError(error);
    } finally {
      signingIn.current = false;
    }
  }

  function prefetchGoogleClient() {
    if (!gateDisabled) void loadGoogleClient();
  }

  return (
    <main
      style={{
        backgroundColor: PALETTE.bg,
        color: PALETTE.ink,
        fontFeatureSettings: '"cv11"',
      }}
      className="flex min-h-screen items-center justify-center px-6 font-[var(--font-inter)]"
    >
      <div className="mx-auto w-full max-w-[420px] py-12">
        <div className="mb-12 text-center">
          <Link
            href="/"
            className="font-[var(--font-fraunces)] inline-block text-[22px] font-medium leading-none"
            style={{ letterSpacing: "-0.02em", color: PALETTE.ink }}
          >
            Hone
          </Link>
        </div>

        <h1
          className="font-[var(--font-fraunces)] mb-3 text-center text-[30px] font-medium leading-[1.15]"
          style={{ letterSpacing: "-0.02em", color: PALETTE.ink }}
        >
          Sign in to Hone
        </h1>

        <p
          className="mb-10 text-center text-[14px] leading-[1.55]"
          style={{ color: PALETTE.muted }}
        >
          Invited users only. Use the email address your studio invitation was
          sent to.
        </p>

        {sentTo !== null ? (
          <SentNotice email={sentTo} codeEntryEnabled={codeEntryEnabled}>
            <CodeForm
              code={code}
              onCode={setCode}
              onSubmit={handleCode}
              otherWay={{
                label: "Ask for a new email",
                onUse: () => {
                  setSentTo(null);
                  setMode("link");
                  setStatus({ kind: "idle" });
                },
              }}
              busy={isBusy}
              gateDisabled={gateDisabled}
              verifying={status.kind === "verifying"}
              error={status.kind === "error" ? status.message : null}
            />
          </SentNotice>
        ) : (
          <>
            {signInRefused && status.kind === "idle" && (
              <p
                role="alert"
                className="mb-6 text-center text-[13px] leading-[1.55]"
                style={{ color: "#B91C1C" }}
              >
                {SIGN_IN_REFUSED_MESSAGE}
              </p>
            )}
            <label className="mb-6 flex items-start gap-3 text-left text-[13px] leading-[1.55]">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(e) => {
                  setAgreed(e.target.checked);
                  if (e.target.checked && status.kind === "error") {
                    setStatus({ kind: "idle" });
                  }
                }}
                disabled={isBusy}
                aria-label="I am using my invited email address"
                className="mt-0.5 h-4 w-4 shrink-0"
              />
              <span style={{ color: PALETTE.ink }}>
                I&rsquo;m using the email address my studio invitation was sent
                to. Hone&rsquo;s{" "}
                <a
                  href="/terms"
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                >
                  Terms of Service
                </a>{" "}
                and{" "}
                <a
                  href="/privacy"
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                >
                  Privacy Policy
                </a>{" "}
                apply; you&rsquo;ll confirm the current versions when you join a
                studio.
              </span>
            </label>

            {googleEnabled && (
              <>
              <button
                type="button"
                onClick={handleGoogle}
                onFocus={prefetchGoogleClient}
                onTouchStart={prefetchGoogleClient}
                disabled={gateDisabled}
                className="mx-auto mb-6 flex min-h-[48px] w-full items-center justify-center gap-3 rounded-lg px-6 py-3 text-[14px] font-medium transition-colors disabled:opacity-50"
                style={{
                  border: "1px solid var(--color-line-strong)",
                  backgroundColor: "#FFFFFF",
                  color: PALETTE.ink,
                }}
                onMouseEnter={(e) => {
                  prefetchGoogleClient();
                  e.currentTarget.style.backgroundColor = PALETTE.hoverBg;
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.backgroundColor = "#FFFFFF";
                }}
              >
                <GoogleGIcon />
                <span>
                  {status.kind === "google"
                    ? "Connecting"
                    : "Continue with Google"}
                </span>
              </button>

              <div className="mb-6 flex items-center gap-4">
                <span
                  aria-hidden="true"
                  className="h-px flex-1"
                  style={{ backgroundColor: PALETTE.rule }}
                />
                <span
                  className="text-[11px] lowercase"
                  style={{ color: PALETTE.muted, letterSpacing: "0.04em" }}
                >
                  or
                </span>
                <span
                  aria-hidden="true"
                  className="h-px flex-1"
                  style={{ backgroundColor: PALETTE.rule }}
                />
              </div>
              </>
            )}

            {mode === "code" ? (
              <CodeForm
                address={{ value: email, onChange: setEmail }}
                code={code}
                onCode={setCode}
                onSubmit={handleCode}
                otherWay={{
                  label: "Email me a sign-in link instead",
                  onUse: () => {
                    setMode("link");
                    setStatus({ kind: "idle" });
                  },
                }}
                busy={isBusy}
                gateDisabled={gateDisabled}
                verifying={status.kind === "verifying"}
                error={status.kind === "error" ? status.message : null}
              />
            ) : (
            <form onSubmit={handleMagicLink}>
              <label
                htmlFor="login-email"
                className="mb-2 block text-left text-[14px] font-medium"
                style={{ color: PALETTE.ink }}
              >
                Email
              </label>
              <input
                id="login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@studio.com"
                disabled={isBusy}
                className="mb-4 block min-h-[48px] w-full rounded-lg border border-line-strong bg-surface px-4 text-base focus-visible:border-fg focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-focus-ring placeholder:text-[#6B6B6B] disabled:opacity-60"
                style={{ color: PALETTE.ink }}
              />

              {botCheck}
              <button
                type="submit"
                disabled={gateDisabled}
                className={`mb-8 block min-h-[48px] w-full rounded-lg px-8 py-3 text-[15px] font-medium enabled:hover:opacity-90 disabled:opacity-50 ${LEAF_CONTROL_PRESS}`}
                style={{
                  backgroundColor: PALETTE.ink,
                  color: PALETTE.bg,
                }}
              >
                {status.kind === "sending" ? "Sending" : "Send magic link"}
              </button>

              {status.kind === "error" && (
                <p
                  role="alert"
                  className="mb-6 text-center text-[13px]"
                  style={{ color: "#B91C1C" }}
                >
                  {status.message}
                </p>
              )}

              {codeEntryEnabled && (
                <button
                  type="button"
                  onClick={() => {
                    setMode("code");
                    setStatus({ kind: "idle" });
                  }}
                  disabled={isBusy}
                  className="mb-6 block w-full text-center text-[13px] underline disabled:opacity-50"
                  style={{ color: PALETTE.ink }}
                >
                  Have a sign-in code?
                </button>
              )}
            </form>
            )}

            <p
              className="text-center text-[12px] leading-[1.55]"
              style={{ color: PALETTE.muted }}
            >
              Need access, or trouble signing in? Email{" "}
              <a
                href="mailto:hello@hone.care"
                className="underline hover:text-[#0A0A0A]"
              >
                hello@hone.care
              </a>
            </p>
          </>
        )}
      </div>
    </main>
  );
}

function GoogleGIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M16.51 8H8.98v3h4.3c-.18 1-.74 1.48-1.6 2.04v2.01h2.6a7.8 7.8 0 0 0 2.38-5.88c0-.57-.05-.66-.15-1.18Z"
        fill="#4285F4"
      />
      <path
        d="M8.98 17c2.16 0 3.97-.72 5.3-1.94l-2.6-2.04c-.72.48-1.64.78-2.7.78-2.07 0-3.83-1.4-4.46-3.28H1.83v2.07A8 8 0 0 0 8.98 17Z"
        fill="#34A853"
      />
      <path
        d="M4.52 10.52a4.8 4.8 0 0 1 0-3.04V5.41H1.83a8 8 0 0 0 0 7.18l2.69-2.07Z"
        fill="#FBBC05"
      />
      <path
        d="M8.98 4.18c1.17 0 2.23.4 3.06 1.2l2.3-2.3A8 8 0 0 0 1.83 5.4l2.69 2.07a4.77 4.77 0 0 1 4.46-3.29Z"
        fill="#EA4335"
      />
    </svg>
  );
}

function SentNotice({ email, codeEntryEnabled, children }: { email: string; codeEntryEnabled: boolean; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <p
        className="font-[var(--font-fraunces)] text-[24px] leading-[1.2]"
        style={{ color: PALETTE.ink, letterSpacing: "-0.02em" }}
      >
        Check your email.
      </p>
      <p
        className="text-[16px] leading-[1.55]"
        style={{ color: PALETTE.muted }}
      >
        {codeEntryEnabled ? "We sent an email to" : "We sent a sign-in link to"}{" "}
        <span className={codeEntryEnabled ? "break-words" : undefined} style={{ color: PALETTE.ink, fontWeight: 500 }}>{email}</span>.
        {codeEntryEnabled && <> Open the link on this device, or enter the {EMAIL_CODE_WORDS} here.</>}
      </p>
      {codeEntryEnabled && <div className="mt-6 w-full">{children}</div>}
      <p
        className="mt-8 text-[12px] leading-[1.55]"
        style={{ color: PALETTE.muted }}
      >
        Didn&rsquo;t get it? Email{" "}
        <a
          href="mailto:hello@hone.care"
          className="underline hover:text-[#0A0A0A]"
        >
          hello@hone.care
        </a>
      </p>
    </div>
  );
}

function CodeForm(props: {
  address?: { value: string; onChange: (v: string) => void };
  code: string;
  onCode: (v: string) => void;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
  otherWay: { label: string; onUse: () => void };
  busy: boolean;
  gateDisabled: boolean;
  verifying: boolean;
  error: string | null;
}) {
  const fieldClass =
    "mb-4 block min-h-[48px] w-full rounded-lg border border-line-strong bg-surface px-4 text-base focus-visible:border-fg focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-focus-ring placeholder:text-[#6B6B6B] disabled:opacity-60";
  const fieldStyle = { color: PALETTE.ink };
  return (
    <form onSubmit={props.onSubmit} data-testid="login-code-form">
      {props.address && (
        <>
          <label
            htmlFor="login-code-email"
            className="mb-2 block text-left text-[14px] font-medium"
            style={{ color: PALETTE.ink }}
          >
            Email
          </label>
          <input
            id="login-code-email"
            type="email"
            required
            autoComplete="email"
            value={props.address.value}
            onChange={(e) => props.address?.onChange(e.target.value)}
            placeholder="you@studio.com"
            disabled={props.busy}
            className={fieldClass}
            style={fieldStyle}
          />
        </>
      )}
      <label
        htmlFor="login-code"
        className="mb-2 block text-left text-[14px] font-medium"
        style={{ color: PALETTE.ink }}
      >
        Sign-in code
      </label>
      <input
        id="login-code"
        {...EMAIL_CODE_FIELD}
        required
        autoFocus={!props.address}
        value={props.code}
        onChange={(e) => props.onCode(e.target.value)}
        disabled={props.busy}
        className={fieldClass}
        style={fieldStyle}
      />
      <button
        type="submit"
        disabled={props.gateDisabled}
        className={`mb-6 block min-h-[48px] w-full rounded-lg px-8 py-3 text-[15px] font-medium enabled:hover:opacity-90 disabled:opacity-50 ${LEAF_CONTROL_PRESS}`}
        style={{
          backgroundColor: PALETTE.ink,
          color: PALETTE.bg,
        }}
      >
        {props.verifying ? "Signing in" : "Sign in"}
      </button>
      {props.error !== null && (
        <p role="alert" className="mb-6 text-center text-[13px]" style={{ color: "#B91C1C" }}>
          {props.error}
        </p>
      )}
      <button
        type="button"
        onClick={props.otherWay.onUse}
        disabled={props.busy}
        className={`${props.address ? "mb-10 " : "min-h-[44px] "}block w-full text-center text-[13px] underline disabled:opacity-50`}
        style={{ color: PALETTE.ink }}
      >
        {props.otherWay.label}
      </button>
    </form>
  );
}
