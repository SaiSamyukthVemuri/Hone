"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { clientAvatarInitials } from "@/lib/clients/profile-avatar";

type Wording = { version: string; wording_sha256: string; wording: string };
type Snapshot = { versions: Record<string, string>; wording: Wording | null };
const Enabled = createContext(false);
const Photos = createContext<{ snapshot: Snapshot; reload: () => void } | null>(null);

export function StaffPhotoScope({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return <Enabled.Provider value={enabled}>{children}</Enabled.Provider>;
}

export function PhotoGroup({ ids, children }: { ids: string[]; children: ReactNode }) {
  const enabled = useContext(Enabled);
  const body = JSON.stringify(ids);
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState<{ body: string; snapshot: Snapshot } | null>(null);
  useEffect(() => {
    if (!enabled || body === "[]") return;
    const controller = new AbortController();
    const signal = controller.signal;
    void fetch("/api/clients/identification-photos", {
      method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { "Content-Type": "application/json" }, body, signal,
    }).then(r => r.ok ? r.json() : null).then((snapshot: Snapshot | null) => {
      if (!signal.aborted) setLoaded(snapshot?.versions ? { body, snapshot } : null);
    }).catch(() => { if (!signal.aborted) setLoaded(null); });
    return () => controller.abort();
  }, [body, enabled, refresh]);

  function reload() {
    setLoaded(null);
    setRefresh(n => n + 1);
  }
  const value = enabled && loaded?.body === body ? { snapshot: loaded.snapshot, reload } : null;
  return <Photos.Provider value={value}>{children}</Photos.Provider>;
}

type Props = {
  id: string;
  name: string;
  editable?: boolean;
  small?: boolean;
  children?: ReactNode;
};

export function ClientAvatar({ id, name, editable, small, children }: Props) {
  const group = useContext(Photos);
  const version = group?.snapshot.versions[id];
  const src = version ? `/api/clients/${encodeURIComponent(id)}/identification-photo?v=${encodeURIComponent(version)}` : null;
  const [broken, setBroken] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const canEdit = editable && group && (group.snapshot.wording || version);
  const avatar = (
    <span className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-surface-sunken font-semibold text-fg-muted ${small ? "size-9 text-xs" : "size-[46px] text-base md:size-[52px]"}`} aria-hidden="true">
      {children ?? clientAvatarInitials(name)}
      {src && src !== broken && (
        // eslint-disable-next-line @next/next/no-img-element -- authenticated, no-store image
        <img key={src} src={src} alt="" loading="lazy" referrerPolicy="no-referrer"
          className="absolute inset-0 size-full object-cover" onError={() => setBroken(src)} />
      )}
    </span>
  );
  if (!canEdit) return avatar;
  return (
    <>
      <button type="button" aria-label={`${version ? "Edit" : "Add"} profile photo for ${name}`}
        className="relative z-10 flex min-h-11 min-w-11 shrink-0 flex-col items-center gap-1 rounded-md text-xs text-fg-muted hover:text-fg focus-visible:outline-2"
        onClick={() => setEditing(true)}>
        {avatar}
        <span className="underline underline-offset-2">{version ? "Edit" : "Add photo"}</span>
      </button>
      {editing && <PhotoEditor key={id} id={id} name={name} wording={group.snapshot.wording} existing={!!version}
        close={() => setEditing(false)} saved={() => { setEditing(false); group.reload(); }} />}
    </>
  );
}

function PhotoEditor({ id, name, wording, existing, close, saved }: {
  id: string; name: string; wording: Wording | null; existing: boolean; close: () => void; saved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [operation, setOperation] = useState("save");
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const secondary = "min-h-11 rounded-lg px-3 text-sm hover:bg-surface-sunken";
  return (
    <dialog ref={dialog} aria-label={`Profile photo for ${name}`} onCancel={event => {
      event.preventDefault();
      if (!busy.current) close();
    }} className="m-auto w-[min(26rem,92vw)] rounded-2xl border border-line bg-surface p-5 text-fg shadow-xl backdrop:bg-black/40">
      <form className="flex flex-col gap-4 text-sm" onSubmit={async event => {
        event.preventDefault();
        if (busy.current) return;
        const form = new FormData(event.currentTarget);
        form.set("client", id);
        form.set("operation", operation);
        busy.current = true;
        setPending(true);
        setError("");
        try {
          const { changeClientIdPhoto } = await import("./id-photo-actions");
          const result = await changeClientIdPhoto(form);
          if (result.error === null) saved();
          else setError(result.error);
        } catch {
          setError("Could not confirm the change. Reload and check the photo.");
        } finally {
          busy.current = false;
          setPending(false);
        }
      }}>
        <h2 className="break-words text-lg font-semibold">{name} · Profile photo</h2>
        <fieldset disabled={pending} className="flex min-w-0 flex-col gap-3">
          {operation === "save" ? <>
            {wording && <>
              {file && preview && (
                // eslint-disable-next-line @next/next/no-img-element -- local preview only
                <img alt="Crop preview" src={preview} className="mx-auto size-28 rounded-full object-cover" />
              )}
              <label className="font-medium">{existing ? "Replace photo" : "Choose a photo"}
                <input type="file" name="image" accept="image/jpeg,image/png,image/webp" required
                  className="mt-2 block min-h-11 w-full text-sm file:mr-2 file:rounded-lg file:bg-surface-sunken file:p-3"
                  onChange={e => { setError(""); setFile(e.target.files?.[0] ?? null); }} />
              </label>
              <p className="text-xs text-fg-muted">JPEG, PNG or WebP up to 8 MB. The center is cropped to a square.</p>
              <p className="whitespace-pre-wrap">{wording.wording}</p>
              <input type="hidden" name="version" value={wording.version} />
              <input type="hidden" name="hash" value={wording.wording_sha256} />
              <label className="flex min-h-11 items-center gap-2">
                <input type="checkbox" required name="permission" value="yes" className="size-5 shrink-0" />
                The client agreed in person to this use of their photo.
              </label>
            </>}
            <div className="flex flex-wrap">
              {existing && <button className={secondary} type="button" onClick={() => setOperation("remove")}>Remove photo</button>}
              <button className={secondary} type="button" onClick={() => setOperation("withdraw")}>Withdraw permission</button>
            </div>
          </> : <p>{operation === "withdraw" ? "Confirm the client withdrew permission in person. Their profile photo will be removed." : "Remove this profile photo and show initials again?"}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={secondary} onClick={close}>Cancel</button>
            {(wording || operation !== "save") && <button className="min-h-11 rounded-lg bg-fg px-4 font-medium text-surface" type="submit">
              {pending ? "Saving…" : operation === "save" ? "Save photo" : operation === "remove" ? "Confirm removal" : "Confirm withdrawal"}
            </button>}
          </div>
        </fieldset>
        {error && <p role="alert">{error}</p>}
      </form>
    </dialog>
  );
}
