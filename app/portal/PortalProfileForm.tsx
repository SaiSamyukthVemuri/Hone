"use client";

import { SuccessCheck } from "@/components/ui/success-check";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SavedText } from "@/components/forms/saved-text";
import { useState, useTransition } from "react";
import { useEarlyAnswer } from "@/lib/forms/early-answers";
import { editableFields, type Profile } from "@/lib/portal/profile";
import type { PhotoState } from "@/lib/portal/profile-photo";
import { saveProfile } from "./profile-actions";
import { changeProfilePhoto } from "./profile-photo-actions";
import styles from "./portal-home.module.css";
import { usePageRefreshAfterAction } from "./use-page-refresh-after-action";

const control = "mt-1 min-h-11 w-full rounded-md border border-[#d9d6cd] bg-white px-3 py-2 text-base font-normal text-[#171711] read-only:bg-[#f7f6f2] read-only:text-[#65645f]";

const SAVED = "Profile saved.";

export function PortalProfileForm({ profile, revision }: { profile: Profile; revision: string }) {
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const { requestPageRefresh } = usePageRefreshAfterAction(profile, pending);
  const [preferred, setPreferred] = useState(profile.preferred_name ?? "");
  const earlyPreferred = useEarlyAnswer<HTMLInputElement>((box) => setPreferred(box.value));
  // Constraint: Keep the revision with the original inputs even if another panel refreshes the server tree.
  const [baseline, setBaseline] = useState(revision);
  function fixed(key: "name" | "date_of_birth" | "phone" | "email", label: string) {
    return <label>{label}<input className={control} value={profile[key] || "Not provided"} readOnly /></label>;
  }
  function field(key: keyof typeof editableFields) {
    const [label, maxLength] = editableFields[key];
    return <label className={key === "address" ? "sm:col-span-2" : ""}>{label}
      {key === "address"
        ? <SavedText saved={profile[key]}><textarea className={control} rows={2} name={key} defaultValue={profile[key] ?? ""} maxLength={maxLength} /></SavedText>
        : <input className={control} type={key.endsWith("phone") ? "tel" : "text"} name={key} maxLength={maxLength}
          {...(key === "preferred_name" ? { ref: earlyPreferred, value: preferred, onChange: (e) => setPreferred(e.target.value) } : { defaultValue: profile[key] ?? "" })} />}
    </label>;
  }
  return <form className="grid gap-5" onChange={() => setMessage("")} onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    start(async () => {
      try {
        const result = await saveProfile(baseline, form);
        if (result.revision) setBaseline(result.revision);
        setMessage(result.error ?? SAVED);
        if (!result.error) requestPageRefresh();
      } catch { setMessage("We couldn’t confirm your update. Reload your profile to check."); }
    });
  }}>
    <fieldset disabled={pending} className="grid min-w-0 gap-4 text-sm font-medium sm:grid-cols-2">
      {fixed("name", "Name on file")}
      {field("preferred_name")}
      {profile.preferred_name && !preferred.trim() && <label className="flex items-center gap-2 sm:col-span-2">
        <input type="checkbox" name="confirm_remove" required /> Remove my preferred name
      </label>}
      {field("pronouns")}
      {fixed("date_of_birth", "Date of birth")}
      {fixed("phone", "Phone")}
      {fixed("email", "Email")}
      {field("address")}
      {field("emergency_contact_name")}
      {field("emergency_contact_phone")}
    </fieldset>
    <p className="text-sm text-[#605e57]">Your studio sees these changes. Some details can only be changed by the studio.</p>
    <div className="flex flex-wrap items-center gap-3">
      <button type="submit" className={styles.primaryLink} disabled={pending}>{pending ? "Saving…" : "Save profile"}</button>
      <span role="status" className="flex items-center gap-2 text-sm">{message === SAVED && <SuccessCheck size="sm" className="text-success-fg" />}{message}</span>
    </div>
  </form>;
}

export function PortalProfilePhoto({ grant, image, initial, scope }: { scope: string; grant: PhotoState; image: string | null; initial: string }) {
  const [pending, start] = useTransition();
  const { requestPageRefresh, cancelPageRefresh, pageUpdateStale } = usePageRefreshAfterAction(grant, pending);
  const [message, setMessage] = useState("");
  const shownMessage = pageUpdateStale ? "Photo updated. Reload the page to see it." : message;
  const [confirm, setConfirm] = useState(false);
  const [open, setOpen] = useState(false);
  function submit(form: FormData) {
    cancelPageRefresh();
    setMessage("");
    start(async () => {
      try {
        form.set("scope", scope);
        const result = await changeProfilePhoto(form);
        setMessage(result.error ?? "Photo updated.");
        if (!result.error) {
          setOpen(false);
          requestPageRefresh();
        }
      } catch { setMessage("Reload your profile to check the photo."); }
    });
  }
  return <div className="mb-6 flex flex-wrap items-center gap-4 border-b border-[#e5e2da] pb-6">
    <div className="grid size-16 place-items-center overflow-hidden rounded-full bg-[#f3f1ec] text-2xl">
      {/* eslint-disable-next-line @next/next/no-img-element -- private response must not be cached */}
      {image ? <img alt="Your profile" src={`/portal/profile-photo?v=${image}`} /> : initial}
    </div>
    <div className="min-w-40 flex-1 text-sm">
      <h3 className="text-base font-semibold">Profile photo</h3>
      <p className="text-[#605e57]">Optional, for identification only. Kept separate from treatment photos.</p>
      {grant.wording && <button className="mr-4 min-h-11 underline" type="button" disabled={pending} onClick={() => setOpen(!open)}>
        {open ? "Cancel" : image ? "Replace photo" : "Upload photo"}
      </button>}
      {grant.withdraw && <button type="button" className="min-h-11 text-[#883925] underline" disabled={pending} onClick={() => setConfirm(true)}>Remove and withdraw permission</button>}
      <ConfirmDialog open={confirm} title="Remove your photo?" description="This also withdraws your permission for the studio to store an identification photo." confirmLabel="Remove photo" tone="danger" onCancel={() => setConfirm(false)} onConfirm={() => {
        setConfirm(false);
        const form = new FormData();
        form.set("operation", "withdraw");
        submit(form);
      }} />
    </div>
    {open && grant.wording && <form className="grid w-full gap-3 text-sm" onSubmit={event => {
      event.preventDefault();
      submit(new FormData(event.currentTarget));
    }}>
      <input type="hidden" name="version" value={grant.version} />
      <input type="hidden" name="hash" value={grant.hash} />
      <label>JPEG, PNG or WebP up to 8 MB<input className={control} type="file" name="image" accept="image/jpeg,image/png,image/webp" required /></label>
      <label className="flex items-start gap-3"><input className="mt-1" type="checkbox" name="consent" value="yes" required />{grant.wording}</label>
      <button disabled={pending} type="submit" className={styles.primaryLink}>{pending ? "Saving…" : "Save photo"}</button>
    </form>}
    {shownMessage && <p className="w-full text-sm" role="status">{shownMessage}</p>}
  </div>;
}
