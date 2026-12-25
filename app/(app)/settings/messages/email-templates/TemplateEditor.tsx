"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { CONTROL_DISABLED, FOCUS_RING, LEAF_CONTROL_PRESS, cx } from "@/components/ui/control-base";

const PRESSABLE = cx(LEAF_CONTROL_PRESS, FOCUS_RING, CONTROL_DISABLED);
import { BRAND_SWATCHES, DESIGNS, resolveTheme } from "@/lib/email/render/designs";
import { darkPreviewHtml } from "@/lib/email/render/dark-preview";
import { FIELD_LABELS, MESSAGE_TEXT_MAX, fieldToken, inlinesToText, messageProblem, richToText, textToInlines, textToRich } from "@/lib/email/render/editor-text";
import { isHexColor } from "@/lib/email/render/contrast";
import { PREVIEW_SOURCES, previewSourceLabel, renderPreview, type PreviewSource, type PreviewStudio } from "@/lib/email/render/preview";
import { sampleCaption, TEMPLATES, type TemplateKey } from "@/lib/email/render/registry";
import { DESIGN_KEYS, type BrandingOverrides, type FieldKey, type Inline, type RichText, type Section, type CareSource, type SectionKind, type TemplateContent } from "@/lib/email/render/types";
import { versionLabel, type BrandingHistoryEntry, type HistoryEntry } from "@/lib/email/render/history";
import {
  discardTemplateDraftAction,
  publishTemplateDraftAction,
  restoreTemplateDefaultAction,
  revertTemplateAction,
  saveBrandingAction,
  saveTemplateDraftAction,
  type EditorResult,
} from "./editor-actions";
import { sendTestEmailAction, type SendTestResult } from "./actions";
import { TemplatePicker } from "./TemplatePicker";
import { removeEmailLogoAction, uploadEmailLogoAction, type LogoResult } from "./logo-actions";

const SECTION_LABELS: Record<SectionKind, string> = {
  hero: "Heading",
  primaryAction: "Manage appointment button",
  calendar: "Add to calendar",
  location: "Location",
  text: "Text",
  preparation: "Before your visit",
  formsOutstanding: "Forms to complete",
  policy: "Changes and cancellations",
  portal: "Client portal",
  previousTime: "Previous time",
  cancellationNotice: "Who cancelled",
  bookAgain: "Book again",
  actionButton: "Main button",
  notice: "Important notice",
  expiry: "When it expires",
  careText: "Care wording",
  review: "Review link",
  closing: "Sign-off",
};

const CARE_HELP: Record<CareSource, string> = {
  aftercare: "Shows the aftercare wording for this visit, from your aftercare settings or the service.",
  warningSigns: "Shows your warning signs wording from your aftercare settings, when you have some.",
  products: "Shows your product recommendations from your aftercare settings, when you have some.",
};

const FAILURE: Record<Exclude<EditorResult, { ok: true }>["reason"], string> = {
  not_owner: "Only studio owners can change email templates.",
  invalid: "Something in this email can't be saved. Check the subject and each section, then try again.",
  stale: "This email was changed in another tab. Reload the page to see the latest version.",
  failed: "That didn't save. Try again in a moment.",
};

const PARTIAL_SAVE = "Your branding was saved, but your wording wasn't, so it is still here to fix.";

const TEST_FAILURE: Record<Exclude<SendTestResult, { ok: true }>["reason"], string> = {
  not_owner: "Only studio owners can send test emails.",
  invalid: "This email can't be sent as it is. Check the subject and each section.",
  test_sending_off: "Test emails are not set up on this site.",
  recipient_not_allowed: "Choose one of the approved test inboxes.",
  send_failed: "The test email could not be sent. Try again in a moment.",
};

const LOGO_FAILURE: Record<Exclude<LogoResult, { ok: true }>["reason"], string> = {
  not_owner: "Only studio owners can change the logo.",
  invalid: "Choose a PNG or JPEG image.",
  too_large: "Choose an image smaller than 1 MB.",
  stale: "Your branding was changed in another tab. Reload the page and try again.",
  failed: "The logo didn't save. Try again in a moment.",
};

type Target = { el: HTMLInputElement | HTMLTextAreaElement; set: (value: string) => void; allowed: ReadonlySet<FieldKey>; subject: boolean };
const FocusContext = createContext<{ focus: (t: Target) => void }>({ focus: () => {} });

function InlineField(props: { label: string; value: Inline[]; allowed: ReadonlySet<FieldKey>; onChange: (v: Inline[]) => void; hint?: string; subject?: boolean }) {
  const { focus } = useContext(FocusContext);
  const text = inlinesToText(props.value);
  const set = (v: string) => props.onChange(textToInlines(v, props.allowed));
  return (
    <FieldLabel label={props.label} hint={props.hint}>
      <input className={fieldControlClass()} value={text} maxLength={500} onFocus={(e) => focus({ el: e.currentTarget, set, allowed: props.allowed, subject: props.subject === true })} onChange={(e) => set(e.target.value)} />
    </FieldLabel>
  );
}

function RichField(props: { label: string; value: RichText; allowed: ReadonlySet<FieldKey>; onChange: (v: RichText) => void }) {
  const { focus } = useContext(FocusContext);
  const [text, setText] = useState(() => richToText(props.value));
  const problem = messageProblem(props.value);
  const set = (v: string) => {
    setText(v);
    props.onChange(textToRich(v, props.allowed));
  };
  return (
    <FieldLabel label={props.label} hint="A blank line starts a new paragraph. Start lines with “- ” for a list.">
      <textarea className={fieldControlClass({ className: "min-h-24" })} value={text} maxLength={MESSAGE_TEXT_MAX} aria-invalid={problem ? true : undefined} onFocus={(e) => focus({ el: e.currentTarget, set, allowed: props.allowed, subject: false })} onChange={(e) => set(e.target.value)} />
      {problem && <span role="alert" className="text-xs text-danger-fg">{problem}</span>}
    </FieldLabel>
  );
}

function Panel({ title, children, action, open }: { title: string; children: ReactNode; action?: ReactNode; open?: boolean }) {
  return (
    <details open={open} className="group border-t border-line pt-3 first:border-t-0 first:pt-0">
      <summary className={cx("flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 rounded-md pointer-fine:min-h-9 [&::-webkit-details-marker]:hidden", FOCUS_RING)}>
        <h2 className="text-sm font-semibold text-fg">{title}</h2>
        <span aria-hidden className="text-lg leading-none text-fg-muted transition-transform duration-150 ease-out group-open:rotate-45">+</span>
      </summary>
      <div className="mt-3 flex flex-col gap-4 pb-2">
        {action && <div className="flex justify-end">{action}</div>}
        {children}
      </div>
    </details>
  );
}

function DesignThumbnail({ designKey }: { designKey: (typeof DESIGN_KEYS)[number] }) {
  const t = resolveTheme({ studioName: "", global: { designKey } });
  return (
    <span aria-hidden className="block w-full overflow-hidden rounded-md border border-line" style={{ background: t.page }}>
      <span className="mx-auto block w-[86%] overflow-hidden" style={{ background: t.card }}>
        <span className="block px-2 py-1.5"><span className="block h-1.5 w-10 rounded-full" style={{ background: t.headerText, opacity: 0.6 }} /></span>
        <span className="block px-2 py-2" style={{ background: t.heroBackground }}>
          <span className="block h-2 w-14 rounded-full" style={{ background: t.heroText }} />
          <span className="mt-1 block h-1.5 w-9 rounded-full" style={{ background: t.heroText, opacity: 0.6 }} />
        </span>
        <span className="block px-2 py-2"><span className="block h-2.5 w-full" style={{ background: t.button, borderRadius: t.radius }} /></span>
      </span>
    </span>
  );
}

function Toggle({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={cx("flex min-h-[44px] items-center justify-between gap-3 text-sm pointer-fine:min-h-8", disabled && "opacity-60")}>
      <span>{label}</span>
      <input type="checkbox" className="size-4 accent-current" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function EnvelopeLines({ from, to, subject }: { from: string; to?: string; subject: string }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-sm [overflow-wrap:anywhere]">
      <dt className="text-fg-muted">From</dt>
      <dd>{from}</dd>
      {to && (<><dt className="text-fg-muted">To</dt><dd>{to}</dd></>)}
      <dt className="text-fg-muted">Subject</dt>
      <dd>{subject}</dd>
    </dl>
  );
}

const FRAME_HEIGHT = 1100;

function PreviewFrame({ title, html, mobile, dark }: { title: string; html: string; mobile: boolean; dark: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(680);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setAvail(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const width = mobile ? 390 : 680;
  const scale = Math.min(1, avail / width);
  return (
    <div ref={box} className="w-full overflow-hidden" style={{ height: FRAME_HEIGHT * scale }}>
      <iframe
        title={title}
        srcDoc={dark ? darkPreviewHtml(html) : html}
        sandbox=""
        className={cx("block rounded-lg border border-line", scale === 1 && "mx-auto")}
        style={{ width, height: FRAME_HEIGHT, transform: scale < 1 ? `scale(${scale})` : undefined, transformOrigin: "top left", colorScheme: dark ? "dark" : "light" }}
      />
    </div>
  );
}

let nextTextId = 0;

export function TemplateEditor(props: {
  templateKey: TemplateKey;
  path: string;
  initialContent: TemplateContent;
  draftVersion: number;
  publishedVersion: number;
  publishedIsDefault: boolean;
  unreadable: boolean;
  history: HistoryEntry[];
  brandingHistory: BrandingHistoryEntry[];
  brandingRevision: number;
  brandingHasDraft: boolean;
  initialBranding: BrandingOverrides;
  logoUrl: string | null;
  studio: PreviewStudio;
  assetOrigin: string | null;
  testRecipients: ReadonlyArray<string>;
  qaSamples: boolean;
}) {
  const router = useRouter();
  const def = TEMPLATES[props.templateKey];
  const allowed = useMemo(() => new Set(def.fields), [def]);
  const subjectAllowed = useMemo(() => new Set<FieldKey>(["studio.name"]), []);
  const [content, setContent] = useState(props.initialContent);
  const [branding, setBranding] = useState(props.initialBranding);
  const [contentDirty, setContentDirty] = useState(false);
  const [brandingDirty, setBrandingDirty] = useState(false);
  const [fieldsVersion, setFieldsVersion] = useState(0);
  const [mobile, setMobile] = useState(false);
  const [dark, setDark] = useState(false);
  const [source, setSource] = useState<PreviewSource>("studio");
  const [status, setStatus] = useState<string | null>(null);
  const [recipient, setRecipient] = useState(0);
  const [pending, start] = useTransition();
  const [brandingRevision, setBrandingRevision] = useState(props.brandingRevision);
  useEffect(() => setBrandingRevision(props.brandingRevision), [props.brandingRevision]);
  const target = useRef<Target | null>(null);

  const editContent = (next: (current: TemplateContent) => TemplateContent) => {
    setContent(next);
    setContentDirty(true);
  };
  const editBranding = (patch: BrandingOverrides) => {
    setBranding((b) => ({ ...b, ...patch }));
    setBrandingDirty(true);
  };
  const editSection = (id: string, patch: Partial<Section>) =>
    editContent((c) => ({ ...c, sections: c.sections.map((s) => (s.id === id ? ({ ...s, ...patch } as Section) : s)) }));
  const move = (index: number, by: -1 | 1) => {
    editContent((c) => {
      const to = index + by;
      if (to < 1 || to >= c.sections.length) return c;
      const sections = [...c.sections];
      [sections[index], sections[to]] = [sections[to], sections[index]];
      return { ...c, sections };
    });
  };
  const textCount = content.sections.filter((s) => s.kind === "text").length;
  const addText = () => {
    const id = `text-${Date.now().toString(36)}-${nextTextId++}`;
    editContent((c) => {
      const sections = [...c.sections];
      sections.splice(sections.length - 1, 0, { id, kind: "text", title: [{ type: "text", text: "A note from us" }], body: [] });
      return { ...c, sections };
    });
  };
  const hero = content.sections.find((s) => s.kind === "hero");
  const calendar = content.sections.find((s) => s.kind === "calendar");
  const location = content.sections.find((s) => s.kind === "location");

  const insert = (key: FieldKey) => {
    const t = target.current;
    if (!t || !t.el.isConnected) {
      setStatus("Click in a text field, then add a booking detail.");
      return;
    }
    if (!t.allowed.has(key)) {
      setStatus(t.subject
        ? `${FIELD_LABELS[key]} can't go in the subject. Only your studio name can.`
        : `${FIELD_LABELS[key]} can't go in this field.`);
      return;
    }
    const at = t.el.selectionStart ?? t.el.value.length;
    const end = t.el.selectionEnd ?? at;
    const token = fieldToken(key);
    t.set(t.el.value.slice(0, at) + token + t.el.value.slice(end));
    requestAnimationFrame(() => {
      t.el.focus();
      t.el.setSelectionRange(at + token.length, at + token.length);
    });
  };

  const preview = useMemo(() => {
    try {
      return {
        email: renderPreview({
          templateKey: props.templateKey,
          designKey: branding.designKey ?? "hone_default",
          source,
          studio: props.studio,
          test: false,
          assetOrigin: props.assetOrigin,
          content,
          branding,
          logoUrl: props.logoUrl,
        }),
        error: null,
      };
    } catch {
      return { email: null, error: "The subject needs some wording before this email can be shown." };
    }
  }, [props.templateKey, props.studio, props.assetOrigin, props.logoUrl, branding, source, content]);

  const run = (work: () => Promise<EditorResult>, done: string) =>
    start(async () => {
      setStatus(null);
      const r = await work();
      if (!r.ok) {
        setStatus(FAILURE[r.reason]);
        return;
      }
      setStatus(done);
      router.refresh();
    });

  const saveDraft = () =>
    start(async () => {
      setStatus(null);
      if (brandingDirty) {
        const b = await saveBrandingAction({ expectedRevision: brandingRevision, branding });
        if (!b.ok) {
          setStatus(FAILURE[b.reason]);
          return;
        }
        if ("revision" in b && typeof b.revision === "number") setBrandingRevision(b.revision);
      }
      if (contentDirty) {
        const r = await saveTemplateDraftAction({ templateKey: props.templateKey, expectedDraftVersion: props.draftVersion, expectedPublishedVersion: props.publishedVersion, content, override: null });
        if (!r.ok && brandingDirty) {
          setBrandingDirty(false);
          setStatus(`${PARTIAL_SAVE} ${FAILURE[r.reason]}`);
          return;
        }
        if (!r.ok) {
          setStatus(FAILURE[r.reason]);
          return;
        }
      }
      setStatus("Draft saved.");
      router.refresh();
    });

  const restoreDefault = () => {
    editContent(() => def.defaultContent());
    setFieldsVersion((v) => v + 1);
    setStatus("Hone's default wording is back. Save the draft to keep it.");
  };

  const [captured, setCaptured] = useState<{ from: string; subject: string; html: string; text: string; to: string } | null>(null);

  const sendTest = () =>
    start(async () => {
      setStatus(null);
      const r = await sendTestEmailAction({
        templateKey: props.templateKey,
        designKey: branding.designKey ?? "hone_default",
        source,
        recipientIndex: recipient,
        content,
        branding,
      });
      if (r.ok && r.captured) {
        setCaptured({ ...r.captured, to: r.sentTo });
        setStatus(`Test email captured for ${r.sentTo}. On this test site nothing is sent.`);
        return;
      }
      setStatus(r.ok ? `Test email sent to ${r.sentTo}. It is marked TEST.` : TEST_FAILURE[r.reason]);
    });

  const dirty = contentDirty || brandingDirty;
  const hasDraft = props.draftVersion > 0 || props.brandingHasDraft;
  const canPublish = hasDraft && !dirty;
  const brandColor = branding.primaryColor ?? DESIGNS[branding.designKey ?? "hone_default"].primaryColor;

  return (
    <FocusContext.Provider value={{ focus: (t) => (target.current = t) }}>
      <div className="grid gap-8 lg:grid-cols-[320px_minmax(0,1fr)] lg:gap-8">
        <fieldset disabled={pending} inert={pending} aria-busy={pending} className="m-0 flex min-w-0 flex-col gap-3 self-start rounded-xl border border-line bg-surface p-5" key={fieldsVersion}>
          <TemplatePicker value={props.templateKey} path={props.path} locked={dirty} />
          {props.unreadable && (
            <p role="alert" className="rounded-md border border-line-strong p-3 text-sm">
              Your saved version of this email couldn&apos;t be opened, so Hone&apos;s default is shown. Saving replaces it.
            </p>
          )}

          <Panel title="Starting design" open>
            <div className="grid grid-cols-2 gap-2">
              {DESIGN_KEYS.map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={(branding.designKey ?? "hone_default") === k}
                  onClick={() => editBranding({ designKey: k, primaryColor: undefined, buttonShape: undefined, fontStack: undefined })}
                  className={cx(
                    "flex flex-col gap-1.5 rounded-lg border-2 p-1.5 text-left text-xs font-medium",
                    PRESSABLE,
                    (branding.designKey ?? "hone_default") === k ? "border-fg" : "border-transparent hover:border-line-strong",
                  )}
                >
                  <DesignThumbnail designKey={k} />
                  <span className="px-0.5">{DESIGNS[k].label}</span>
                </button>
              ))}
            </div>
          </Panel>

          <Panel title="Studio branding" open>
            <p className="text-xs text-fg-muted">Used in every email once you publish.</p>
            <FieldLabel label="Studio name">
              <input
                className={fieldControlClass()}
                value={branding.displayName ?? ""}
                placeholder={props.studio.name}
                maxLength={80}
                onChange={(e) => editBranding({ displayName: e.target.value.trim() ? e.target.value : null })}
              />
            </FieldLabel>
            <p className="text-xs text-fg-muted">Shown inside the email. The sender stays {props.studio.name}.</p>
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-fg-muted">Logo</span>
              <div className="flex flex-wrap items-center gap-3">
                {props.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={props.logoUrl} alt="Your email logo" className="h-10 max-w-40 rounded border border-line object-contain" />
                ) : (
                  <span className="text-sm text-fg-muted">No logo. Your studio name is shown instead.</span>
                )}
                <label className={cx("inline-flex min-h-[44px] cursor-pointer items-center rounded-md border border-line px-3 text-sm hover:border-line-strong focus-within:ring-2 focus-within:ring-focus-ring pointer-fine:min-h-8", LEAF_CONTROL_PRESS, (pending || dirty) && "pointer-events-none opacity-60")}>
                  {props.logoUrl ? "Replace logo" : "Upload logo"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg"
                    className="sr-only"
                    disabled={pending || dirty}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      const form = new FormData();
                      form.set("logo", file);
                      form.set("expectedRevision", String(brandingRevision));
                      start(async () => {
                        const r = await uploadEmailLogoAction(form);
                        setStatus(r.ok ? "Logo saved." : LOGO_FAILURE[r.reason]);
                        if (r.ok) router.refresh();
                      });
                    }}
                  />
                </label>
                {props.logoUrl && (
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={pending || dirty}
                    onClick={() =>
                      start(async () => {
                        const r = await removeEmailLogoAction({ expectedRevision: brandingRevision });
                        setStatus(r.ok ? "Logo removed." : LOGO_FAILURE[r.reason]);
                        if (r.ok) router.refresh();
                      })
                    }
                  >
                    Remove logo
                  </Button>
                )}
              </div>
              {dirty && <span className="text-xs text-fg-muted">Save your changes before changing the logo.</span>}
              <span className="text-xs text-fg-muted">PNG or JPEG, up to 1 MB. Your logo is public, like any image in an email.</span>
            </div>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-xs font-medium text-fg-muted">Brand colour</legend>
              <div className="flex flex-wrap items-center gap-2">
                {BRAND_SWATCHES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Brand colour ${c}`}
                    aria-pressed={brandColor.toUpperCase() === c.toUpperCase()}
                    onClick={() => editBranding({ primaryColor: c })}
                    className={cx("size-9 rounded-full border-2", PRESSABLE, brandColor.toUpperCase() === c.toUpperCase() ? "border-fg" : "border-transparent")}
                    style={{ background: c }}
                  />
                ))}
                <input
                  aria-label="Custom brand colour"
                  type="color"
                  className={cx("size-9 cursor-pointer rounded-full border border-line", FOCUS_RING)}
                  value={brandColor}
                  onChange={(e) => isHexColor(e.target.value) && editBranding({ primaryColor: e.target.value.toUpperCase() as `#${string}` })}
                />
              </div>
            </fieldset>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-xs font-medium text-fg-muted">Heading style and button shape</legend>
              <div className="flex flex-wrap gap-2">
                {(["serif", "sans"] as const).map((f) => (
                  <Button key={f} size="sm" variant={(branding.fontStack ?? DESIGNS[branding.designKey ?? "hone_default"].fontStack) === f ? "primary" : "secondary"} onClick={() => editBranding({ fontStack: f })}>
                    {f === "serif" ? "Classic" : "Modern"}
                  </Button>
                ))}
                <span className="w-2" />
                {(["square", "rounded", "pill"] as const).map((b) => (
                  <Button key={b} size="sm" variant={(branding.buttonShape ?? DESIGNS[branding.designKey ?? "hone_default"].buttonShape) === b ? "primary" : "secondary"} onClick={() => editBranding({ buttonShape: b })}>
                    {b[0].toUpperCase() + b.slice(1)}
                  </Button>
                ))}
              </div>
            </fieldset>
          </Panel>

          <Panel title="Subject and wording" open>
            <InlineField label="Subject" subject value={content.subject} allowed={subjectAllowed} onChange={(subject) => editContent((c) => ({ ...c, subject }))} hint="Only your studio name can go in a subject, so the inbox never shows a client's details." />
            <div className="flex flex-col gap-2">
              <span className="text-xs text-fg-muted">Click in a text field, then add a booking detail.</span>
              <div className="flex flex-wrap gap-1.5">
                {def.fields.map((k) => (
                  <button key={k} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(k)} className={cx("inline-flex min-h-[44px] items-center rounded-full border border-line px-2.5 text-xs hover:border-line-strong pointer-fine:min-h-7", PRESSABLE)}>
                    {FIELD_LABELS[k]}
                  </button>
                ))}
              </div>
            </div>
            {hero?.kind === "hero" && (
              <>
                <InlineField label="Label above the heading" value={hero.tag} allowed={allowed} onChange={(tag) => editSection(hero.id, { tag })} />
                <InlineField label="Title" value={hero.heading} allowed={allowed} onChange={(heading) => editSection(hero.id, { heading })} />
              </>
            )}
          </Panel>

          <Panel title="Sections and order" action={textCount < 5 ? <Button size="sm" variant="quiet" onClick={addText}>Add a text section</Button> : undefined}>
            <ol className="flex flex-col gap-3">
              {content.sections.map((s, i) => (
                <li key={s.id} className={cx("flex flex-col gap-3 rounded-md border border-line p-3", s.hidden && "opacity-70")}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{SECTION_LABELS[s.kind]}</span>
                    {s.kind !== "hero" && (
                      <div className="flex items-center gap-1">
                        <Button size="sm" variant="quiet" aria-label={`Move ${SECTION_LABELS[s.kind]} up`} disabled={i <= 1} onClick={() => move(i, -1)}>↑</Button>
                        <Button size="sm" variant="quiet" aria-label={`Move ${SECTION_LABELS[s.kind]} down`} disabled={i >= content.sections.length - 1} onClick={() => move(i, 1)}>↓</Button>
                        {s.kind === "text" ? (
                          <Button size="sm" variant="quiet" onClick={() => editContent((c) => ({ ...c, sections: c.sections.filter((x) => x.id !== s.id) }))}>Remove</Button>
                        ) : (
                          def.removableSections.includes(s.kind) && (
                            <Button size="sm" variant="quiet" onClick={() => editSection(s.id, { hidden: !s.hidden })}>{s.hidden ? "Show" : "Hide"}</Button>
                          )
                        )}
                      </div>
                    )}
                  </div>
                  {!s.hidden && (s.kind === "primaryAction" || s.kind === "calendar") && (
                    <InlineField label="Button text" value={s.label} allowed={allowed} onChange={(label) => editSection(s.id, { label })} />
                  )}
                  {!s.hidden && (s.kind === "text" || s.kind === "policy" || s.kind === "preparation" || s.kind === "formsOutstanding" || s.kind === "previousTime" || s.kind === "careText") && (
                    <InlineField label="Title" value={s.title} allowed={allowed} onChange={(title) => editSection(s.id, { title })} />
                  )}
                  {!s.hidden && (s.kind === "text" || s.kind === "policy" || s.kind === "formsOutstanding" || s.kind === "portal" || s.kind === "bookAgain") && (
                    <RichField label="Message" value={s.body} allowed={allowed} onChange={(body) => editSection(s.id, { body })} />
                  )}
                  {!s.hidden && (s.kind === "formsOutstanding" || s.kind === "portal" || s.kind === "bookAgain" || (s.kind === "actionButton" && s.action !== "claimOpening") || s.kind === "review") && (
                    <InlineField label="Button text" value={s.label} allowed={allowed} onChange={(label) => editSection(s.id, { label })} />
                  )}
                  {s.kind === "policy" && <p className="text-xs text-fg-muted">This section appears only when the client can change the booking online.</p>}
                  {s.kind === "preparation" && <p className="text-xs text-fg-muted">Shows the preparation notes for the booked service, when it has some.</p>}
                  {(s.kind === "notice" || s.kind === "expiry") && <p className="text-xs text-fg-muted">This wording is set by Hone so it stays accurate.</p>}
                  {s.kind === "actionButton" && s.action === "claimOpening" && <p className="text-xs text-fg-muted">Set by Hone. Each client gets their own link. It works once and stops working when the invitation expires.</p>}
                  {s.kind === "cancellationNotice" && <p className="text-xs text-fg-muted">Says whether the client or your studio cancelled. This wording is set by Hone.</p>}
                  {s.kind === "previousTime" && <p className="text-xs text-fg-muted">Shows the old date and time, crossed out.</p>}
                  {s.kind === "careText" && <p className="text-xs text-fg-muted">{CARE_HELP[s.source]}</p>}
                  {s.kind === "review" && <p className="text-xs text-fg-muted">Shows only when you have a review link in your aftercare settings.</p>}
                  {s.kind === "formsOutstanding" && <p className="text-xs text-fg-muted">Shows only when the client still has forms to complete, including consent forms to sign.</p>}
                </li>
              ))}
            </ol>
          </Panel>

          <Panel title="Appointment details">
            {hero?.kind === "hero" && (
              <>
                <Toggle label="Duration" checked={hero.details.duration} onChange={(v) => editSection(hero.id, { details: { ...hero.details, duration: v } })} />
                <Toggle label="Practitioner" checked={hero.details.practitioner} onChange={(v) => editSection(hero.id, { details: { ...hero.details, practitioner: v } })} />
                <Toggle label="Service" checked={hero.details.service} onChange={(v) => editSection(hero.id, { details: { ...hero.details, service: v } })} />
              </>
            )}
            {calendar && <Toggle label="Add to calendar link" checked={!calendar.hidden} onChange={(v) => editSection(calendar.id, { hidden: !v })} />}
            {location?.kind === "location" && <Toggle label="Map" checked={location.map && !location.hidden} disabled={location.hidden} onChange={(v) => editSection(location.id, { map: v })} />}
            <Toggle label="Studio contact details" checked={content.footer.contact} onChange={(v) => editContent((c) => ({ ...c, footer: { contact: v } }))} />
          </Panel>

          <Panel title="Version history">
            <p className="text-sm text-fg-muted">
              {props.publishedVersion === 0 || props.publishedIsDefault ? "Hone's default is your published version." : "Your own version is published."}
              {props.draftVersion > 0 && " You have an unpublished draft."}
              {props.brandingHasDraft && " Your branding has unpublished changes. Publishing applies them to every email."}
            </p>
            {props.history.filter((h) => h.state !== "draft").length > 0 && (
              <ol className="flex flex-col divide-y divide-line text-sm">
                {props.history
                  .filter((h) => h.state !== "draft")
                  .slice(0, 10)
                  .map((h) => (
                    <li key={h.id} className="flex items-center justify-between gap-3 py-2">
                      <span className="flex min-w-0 flex-col">
                        <span className="font-medium">{versionLabel(h)}</span>
                        <span className="text-xs text-fg-muted">{h.by ? `${h.when} · ${h.by}` : h.when}</span>
                      </span>
                      {h.state === "published" ? (
                        <span className="shrink-0 rounded-full border border-line px-2 py-0.5 text-xs text-fg-muted">In use</span>
                      ) : (
                        <Button size="sm" variant="quiet" disabled={pending} onClick={() => run(() => revertTemplateAction({ templateKey: props.templateKey, versionId: h.id, publishedVersion: props.publishedVersion }), "That version is published again.")}>
                          Use this version
                        </Button>
                      )}
                    </li>
                  ))}
              </ol>
            )}
            {props.brandingHistory.length > 0 && (
              <div className="flex flex-col gap-1">
                <h3 className="text-xs font-medium text-fg-muted">Branding, shared by every email</h3>
                <ol className="flex flex-col divide-y divide-line text-sm">
                  {props.brandingHistory.slice(0, 5).map((b, i) => (
                    <li key={b.revision} className="flex items-center justify-between gap-3 py-2">
                      <span className="flex min-w-0 flex-col">
                        <span className="font-medium">{i === 0 ? "Current branding" : "Earlier branding"}</span>
                        <span className="text-xs text-fg-muted">{b.by ? `${b.when} · ${b.by}` : b.when}</span>
                      </span>
                      {i === 0 && <span className="shrink-0 rounded-full border border-line px-2 py-0.5 text-xs text-fg-muted">In use</span>}
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {hasDraft && (
              <Button size="sm" variant="quiet" disabled={pending} onClick={() => run(() => discardTemplateDraftAction({ templateKey: props.templateKey, draftVersion: props.draftVersion, brandingRevision }), "Draft discarded.")}>
                Discard unpublished changes
              </Button>
            )}
            {!props.publishedIsDefault && (
              <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(() => restoreTemplateDefaultAction({ templateKey: props.templateKey, publishedVersion: props.publishedVersion }), "Hone's default is published again.")}>
                Publish Hone&apos;s default
              </Button>
            )}
          </Panel>
        </fieldset>

        <div className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-4 lg:self-start">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs font-semibold tracking-wide text-fg-muted">LIVE PREVIEW</span>
            <div className="flex flex-wrap items-center gap-2">
              {props.qaSamples && (
                <select aria-label="QA sample studio" className={fieldControlClass({ fullWidth: false, className: "py-1" })} value={source} onChange={(e) => setSource(e.target.value as PreviewSource)}>
                  {PREVIEW_SOURCES.map((k) => (
                    <option key={k} value={k}>{k === "studio" ? "Your studio" : `QA: ${previewSourceLabel(k)}`}</option>
                  ))}
                </select>
              )}
              <div role="group" aria-label="Preview size" className="flex rounded-lg border border-line p-0.5">
                <Button size="sm" variant={mobile ? "quiet" : "primary"} aria-pressed={!mobile} onClick={() => setMobile(false)}>Desktop</Button>
                <Button size="sm" variant={mobile ? "primary" : "quiet"} aria-pressed={mobile} onClick={() => setMobile(true)}>Mobile</Button>
              </div>
              <div role="group" aria-label="Preview colour mode" className="flex rounded-lg border border-line p-0.5">
                <Button size="sm" variant={dark ? "quiet" : "primary"} aria-pressed={!dark} onClick={() => setDark(false)}>Light</Button>
                <Button size="sm" variant={dark ? "primary" : "quiet"} aria-pressed={dark} onClick={() => setDark(true)}>Dark</Button>
              </div>
            </div>
          </div>
          {captured ? (
            <div className="flex flex-col gap-3 rounded-lg border border-line-strong p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-fg">Test email captured, not sent</h2>
                <Button size="sm" variant="secondary" onClick={() => setCaptured(null)}>Back to live preview</Button>
              </div>
              <EnvelopeLines from={captured.from} to={captured.to} subject={captured.subject} />
              <PreviewFrame title="Captured test email" html={captured.html} mobile={mobile} dark={dark} />
              <details className="text-sm">
                <summary className="cursor-pointer text-fg-muted">Plain-text version</summary>
                <pre className="mt-2 whitespace-pre-wrap break-words font-sans text-sm">{captured.text}</pre>
              </details>
            </div>
          ) : preview.email ? (
            <>
              <EnvelopeLines from={preview.email.senderName} subject={preview.email.subject} />
              <PreviewFrame title={`${def.label} preview`} html={preview.email.html} mobile={mobile} dark={dark} />
              <p className="text-center text-xs text-fg-muted">{sampleCaption(props.templateKey)}</p>
            </>
          ) : (
            <p role="alert" className="rounded-md border border-line-strong p-4 text-sm">{preview.error}</p>
          )}
        </div>
      </div>

      <div className="sticky bottom-0 z-10 -mx-4 mt-6 flex flex-wrap items-center gap-2 border-t border-line bg-surface px-4 py-3">
        <Button variant="primary" disabled={!dirty || !preview.email} pending={pending} onClick={saveDraft}>Save draft</Button>
        {props.testRecipients.length === 0 && (
          <Button variant="secondary" disabled title="Test emails are not set up on this site.">Send test</Button>
        )}
        {props.testRecipients.length > 0 && (
          <span className="flex items-center gap-2">
            {props.testRecipients.length > 1 && (
              <select aria-label="Test inbox" className={fieldControlClass({ fullWidth: false, className: "py-1" })} value={recipient} onChange={(e) => setRecipient(Number(e.target.value))}>
                {props.testRecipients.map((r, i) => (
                  <option key={r + i} value={i}>{r}</option>
                ))}
              </select>
            )}
            <Button variant="secondary" disabled={pending || !preview.email} onClick={sendTest}>Send test</Button>
          </span>
        )}
        <Button
          variant="secondary"
          disabled={!canPublish || pending}
          title={dirty ? "Save the draft first" : undefined}
          onClick={() => run(() => publishTemplateDraftAction({ templateKey: props.templateKey, draftVersion: props.draftVersion, publishedVersion: props.publishedVersion, brandingRevision }), "Published.")}
        >
          Publish
        </Button>
        <Button variant="quiet" disabled={pending} onClick={restoreDefault}>Restore default</Button>
        {props.testRecipients.length === 0 && <span className="w-full text-xs text-fg-muted">Test emails are not set up on this site.</span>}
        {status && <p role="status" className="w-full text-sm text-fg-muted">{status}</p>}
      </div>
    </FocusContext.Provider>
  );
}
