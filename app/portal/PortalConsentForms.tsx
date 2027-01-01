"use client";

import { lostResponse } from "@/lib/actions/action-result";
import { SuccessCheck } from "@/components/ui/success-check";
import { useEffect, useState } from "react";
import { useSubmissionTransition } from "@/components/use-submission-transition";
import { useRouter } from "next/navigation";
import type { ConsentFormTemplateForPortal } from "@/lib/consent/queries";
import { TREATMENT_CONSENT_STATUS_LABEL, type TreatmentConsentState } from "@/lib/consent/signature-status";
import { signConsentFormAction } from "./consent-actions";
import { PortalPageReload } from "./PortalPageReload";

const SIGNATURE_MAX = 200;
const PAGE_UPDATE_TICK_MS = 1_000;
const PAGE_UPDATE_REFRESH_EVERY_MS = 4_000;
const PAGE_UPDATE_GIVE_UP_MS = 30_000;

export type ConsentFormTemplateForSigning = ConsentFormTemplateForPortal & {
  renderedTemplateHash: string;
  treatmentState?: TreatmentConsentState;
};

const formKey = (pageOwner: string, t: ConsentFormTemplateForSigning) =>
  JSON.stringify([pageOwner, t.id, t.renderedTemplateHash, t.form_type]);
const signedLabel = (t: ConsentFormTemplateForSigning) => (t.form_type === "photo_consent" ? "Submitted" : "Signed");

export function PortalConsentForms({
  templates,
  pageOwner,
}: {
  templates: ConsentFormTemplateForSigning[];
  pageOwner: string;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  // Constraint: kept here, not in the form, so opening another form never offers a signed one again.
  const [signedKeys, setSignedKeys] = useState<readonly string[]>([]);
  const [signing, beginSigning, isSigning] = useSubmissionTransition();

  if (templates.length === 0) return null;

  return (
    <section className="flex flex-col gap-3">
      <h2
        className="text-[13px] font-medium"
        style={{ color: "#6B6B6B" }}
      >
        Forms to review
      </h2>
      <ul className="flex flex-col gap-3">
        {templates.map((t) => {
          const key = formKey(pageOwner, t);
          const signed = signedKeys.includes(key);
          return (
          <li key={t.id}>
            {openId === t.id ? (
              <PortalConsentSignForm
                key={key}
                template={t}
                pageOwner={pageOwner}
                pending={signing}
                signed={signed}
                onSigned={() => setSignedKeys((keys) => [...keys, key])}
                startTransition={beginSigning}
                onCancel={() => { if (!isSigning()) setOpenId(null); }}
              />
            ) : (
              <article
                className="flex flex-col gap-2 p-5"
                style={{
                  backgroundColor: "#FFFFFF",
                  border: "1px solid #cfd0c8",
                }}
              >
                <header className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-[15px] font-medium text-[#0A0A0A]">
                    {t.title}
                  </p>
                  <p
                    className="text-[13px] font-medium"
                    style={{ color: "#6B6B6B" }}
                  >
                    {signed ? signedLabel(t) : t.treatmentState ? TREATMENT_CONSENT_STATUS_LABEL[t.treatmentState] : "Not signed"}
                  </p>
                </header>
                {t.description && (
                  <p
                    className="text-[14px] leading-relaxed"
                    style={{ color: "#3F3F3F" }}
                  >
                    {t.description}
                  </p>
                )}
                {!signed && <button
                  type="button"
                  disabled={signing}
                  onClick={() => { if (!isSigning()) setOpenId(t.id); }}
                  className="self-start inline-flex min-h-11 items-center justify-center rounded-full px-5 py-2 text-[14px] font-medium"
                  style={{
                    backgroundColor: "#0A0A0A",
                    color: "#FAFAF7",
                  }}
                >
                  Review and sign
                </button>}
              </article>
            )}
          </li>
          );
        })}
      </ul>
    </section>
  );
}

function PortalConsentSignForm({
  template,
  pageOwner,
  onCancel,
  pending,
  signed,
  onSigned,
  startTransition,
}: {
  template: ConsentFormTemplateForSigning;
  pageOwner: string;
  onCancel: () => void;
  pending: boolean;
  signed: boolean;
  onSigned: () => void;
  startTransition: (action: () => Promise<void>) => void;
}) {
  const [signatureName, setSignatureName] = useState("");
  const [agreed, setAgreed] = useState(false);
  const isPhotoConsent = template.form_type === "photo_consent";
  const [photoResponse, setPhotoResponse] = useState<
    "accepted" | "denied" | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const [pageUpdateStale, setPageUpdateStale] = useState(false);
  const [, retryRender] = useState(0);

  // Constraint: bundled React can drop a suspended transition wake-up (react#35399); updates retry it
  useEffect(() => {
    if (!signed || pending) return;
    router.refresh();
    let elapsed = 0;
    const timer = setInterval(() => {
      elapsed += PAGE_UPDATE_TICK_MS;
      retryRender((n) => n + 1);
      if (elapsed >= PAGE_UPDATE_GIVE_UP_MS) {
        clearInterval(timer);
        setPageUpdateStale(true);
      } else if (elapsed % PAGE_UPDATE_REFRESH_EVERY_MS === 0) {
        router.refresh();
      }
    }, PAGE_UPDATE_TICK_MS);
    return () => clearInterval(timer);
  }, [signed, pending, router]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending || signed) return;
    setError(null);
    const trimmed = signatureName.trim();
    if (trimmed.length === 0) {
      setError("Type your full name to sign.");
      return;
    }
    if (trimmed.length > SIGNATURE_MAX) {
      setError(`Name must be ${SIGNATURE_MAX} characters or fewer.`);
      return;
    }
    if (!agreed) {
      setError("Please confirm you have read and agree to this form.");
      return;
    }
    if (isPhotoConsent && photoResponse == null) {
      setError("Please choose your photo consent response.");
      return;
    }
    const fd = new FormData();
    fd.set("template_id", template.id);
    fd.set("signature_name", trimmed);
    fd.set("agreed", "true");
    fd.set("rendered_template_hash", template.renderedTemplateHash);
    fd.set("rendered_form_type", template.form_type);
    fd.set("page_owner", pageOwner);
    if (isPhotoConsent && photoResponse != null) {
      fd.set("response", photoResponse);
    }
    startTransition(async () => {
      const r = await signConsentFormAction(fd).catch(
        lostResponse("We couldn’t confirm your signature. Check your connection and review your forms before signing again."),
      );
      if (!r.ok) {
        setError(r.error);
        return;
      }
      onSigned();
    });
  }

  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-4 p-5"
      style={{
        backgroundColor: "#FFFFFF",
        border: "1px solid #cfd0c8",
      }}
    >
      <fieldset disabled={pending || signed} className="contents">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="text-[15px] font-medium text-[#0A0A0A]">{template.title}</p>
          {template.treatmentState && <p className="text-[12px] text-[#6B6B6B]">Version {template.version}</p>}
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="text-[13px] underline"
          style={{ color: "#6B6B6B" }}
        >
          Close
        </button>
      </header>
      {template.description && (
        <p
          className="text-[14px] leading-relaxed"
          style={{ color: "#3F3F3F" }}
        >
          {template.description}
        </p>
      )}

      <div
        className="whitespace-pre-wrap text-[14px] leading-relaxed text-[#0A0A0A]"
        style={{ maxHeight: "420px", overflowY: "auto" }}
      >
        {template.body}
      </div>

      {isPhotoConsent && (
        <fieldset className="flex flex-col gap-2">
          <legend
            className="text-[13px] font-medium"
            style={{ color: "#6B6B6B" }}
          >
            Choose your photo consent response
          </legend>
          <label
            className="flex items-start gap-3 text-[14px] leading-[1.5]"
            style={{ color: "#0A0A0A" }}
          >
            <input
              type="radio"
              name="photo_response"
              value="accepted"
              checked={photoResponse === "accepted"}
              onChange={() => setPhotoResponse("accepted")}
              className="mt-1 h-4 w-4 flex-none"
            />
            <span>I consent to photo use as described above.</span>
          </label>
          <label
            className="flex items-start gap-3 text-[14px] leading-[1.5]"
            style={{ color: "#0A0A0A" }}
          >
            <input
              type="radio"
              name="photo_response"
              value="denied"
              checked={photoResponse === "denied"}
              onChange={() => setPhotoResponse("denied")}
              className="mt-1 h-4 w-4 flex-none"
            />
            <span>I do not consent to photo use.</span>
          </label>
        </fieldset>
      )}

      <label className="flex flex-col gap-1.5">
        <span
          className="text-[13px] font-medium"
          style={{ color: "#6B6B6B" }}
        >
          Type your full name to sign
        </span>
        <input
          type="text"
          value={signatureName}
          onChange={(e) => setSignatureName(e.target.value)}
          maxLength={SIGNATURE_MAX}
          placeholder="e.g. Alex Smith"
          autoComplete="name"
          className="min-h-12 w-full rounded-xl border border-[#cfd0c8] bg-white px-4 py-2.5 text-[16px] focus-visible:border-[#171914] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171914]"
        />
      </label>

      <label
        className="flex items-start gap-3 text-[14px] leading-[1.5]"
        style={{ color: "#0A0A0A" }}
      >
        <input
          type="checkbox"
          checked={agreed}
          onChange={(e) => setAgreed(e.target.checked)}
          className="mt-1 h-4 w-4 flex-none"
        />
        <span>I have read and agree to this form.</span>
      </label>

      {error && (
        <p
          className="text-[13px]"
          style={{ color: "#A03030" }}
          role="alert"
        >
          {error}
        </p>
      )}
      <PortalPageReload error={error} />

      {pageUpdateStale && (
        <p className="text-[13px]" style={{ color: "#6B6B6B" }} role="status">
          Signed. Reload the page to see your updated forms.
        </p>
      )}

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={
            signed
            || pending
            || signatureName.trim().length === 0
            || !agreed
            || (isPhotoConsent && photoResponse == null)
          }
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 py-2 text-[14px] font-medium disabled:opacity-50"
          style={{
            backgroundColor: "#0A0A0A",
            color: "#FAFAF7",
          }}
        >
          {signed && <SuccessCheck size="sm" />}
          {signed
            ? signedLabel(template)
            : pending
            ? isPhotoConsent
              ? "Submitting..."
              : "Signing..."
            : isPhotoConsent
              ? "Submit response"
              : "Sign form"}
        </button>
      </div>
      </fieldset>
    </form>
  );
}
