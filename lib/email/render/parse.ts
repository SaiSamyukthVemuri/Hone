import { isHexColor } from "./contrast";
import { FIELD_LABELS, MESSAGE_BLOCKS_MAX, MESSAGE_TEXT_MAX } from "./editor-text";
import { TEMPLATES, type TemplateKey } from "./registry";
import {
  CARE_SOURCES,
  type CareSource,
  NOTICE_KEYS,
  type ButtonAction,
  type NoticeKey,
  DESIGN_KEYS,
  FIELD_KEYS,
  type BrandingOverrides,
  type DetailToggles,
  type FieldKey,
  type Inline,
  type RichBlock,
  type RichText,
  type Section,
  type SectionKind,
  type TemplateContent,
} from "./types";

const MAX_TEXT = MESSAGE_TEXT_MAX;
const MAX_INLINES = 200;
const MAX_BLOCKS = MESSAGE_BLOCKS_MAX;
const MAX_SECTIONS = 20;
const MAX_TEXT_SECTIONS = 5;
const SECTION_ID = /^[a-z][a-z0-9-]{0,39}$/;

class Invalid extends Error {}
const fail = (why: string): never => {
  throw new Invalid(why);
};

function obj(v: unknown, keys: ReadonlyArray<string>, optional: ReadonlyArray<string> = []): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail("not an object");
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!keys.includes(k) && !optional.includes(k)) fail(`unknown key ${k}`);
  for (const k of keys) if (!(k in o)) fail(`missing ${k}`);
  return o;
}
const bool = (v: unknown): boolean => (typeof v === "boolean" ? v : fail("not a boolean"));
const optBool = (v: unknown): boolean | undefined => (v === undefined ? undefined : bool(v));
const str = (v: unknown, max = MAX_TEXT): string => (typeof v === "string" && v.length <= max ? v : fail("bad string"));
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) && v.length <= max ? v : fail("bad array"));

const TOKEN_LABELS = new Set(Object.values(FIELD_LABELS).map((l) => l.toLowerCase()));
function plainText(v: unknown, max?: number): string {
  const text = str(v, max);
  for (const m of text.matchAll(/\{([^{}]{1,60})\}/g)) {
    if (TOKEN_LABELS.has(m[1].trim().toLowerCase())) fail("unresolved detail token");
  }
  return text;
}

function inline(v: unknown, fields: ReadonlySet<FieldKey>): Inline {
  const type = (v as { type?: unknown })?.type;
  if (type === "text") {
    const o = obj(v, ["type", "text"], ["bold", "italic"]);
    const out: Inline = { type: "text", text: plainText(o.text) };
    if (o.bold !== undefined) out.bold = bool(o.bold);
    if (o.italic !== undefined) out.italic = bool(o.italic);
    return out;
  }
  if (type === "field") {
    const o = obj(v, ["type", "key"]);
    const key = str(o.key, 64) as FieldKey;
    if (!(FIELD_KEYS as readonly string[]).includes(key) || !fields.has(key)) fail(`field ${key} not allowed`);
    return { type: "field", key };
  }
  if (type === "link") {
    const o = obj(v, ["type", "href", "text"]);
    const href = str(o.href, 500);
    if (!/^(https:\/\/|mailto:|tel:)/i.test(href)) fail("link scheme");
    return { type: "link", href, text: plainText(o.text, 200) };
  }
  return fail("bad inline");
}
const inlines = (v: unknown, fields: ReadonlySet<FieldKey>): Inline[] => arr(v, MAX_INLINES).map((n) => inline(n, fields));

function block(v: unknown, fields: ReadonlySet<FieldKey>): RichBlock {
  const type = (v as { type?: unknown })?.type;
  if (type === "paragraph" || type === "subheading") {
    const o = obj(v, ["type", "children"]);
    return { type, children: inlines(o.children, fields) };
  }
  if (type === "list") {
    const o = obj(v, ["type", "ordered", "items"]);
    return { type: "list", ordered: bool(o.ordered), items: arr(o.items, MAX_BLOCKS).map((i) => inlines(i, fields)) };
  }
  if (type === "divider") {
    obj(v, ["type"]);
    return { type: "divider" };
  }
  return fail("bad block");
}
const rich = (v: unknown, fields: ReadonlySet<FieldKey>): RichText => arr(v, MAX_BLOCKS).map((b) => block(b, fields));

function details(v: unknown): DetailToggles {
  const o = obj(v, ["duration", "practitioner", "service"]);
  return { duration: bool(o.duration), practitioner: bool(o.practitioner), service: bool(o.service) };
}

function section(v: unknown, fields: ReadonlySet<FieldKey>): Section {
  const kind = (v as { kind?: unknown })?.kind as SectionKind;
  const base = ["id", "kind"];
  const opt = ["hidden"];
  const id = (o: Record<string, unknown>) => {
    const s = str(o.id, 40);
    return SECTION_ID.test(s) ? s : fail("section id");
  };
  const hidden = (o: Record<string, unknown>) => (optBool(o.hidden) ? { hidden: true } : {});
  switch (kind) {
    case "hero": {
      const o = obj(v, [...base, "tag", "heading", "details"], opt);
      return { id: id(o), kind, ...hidden(o), tag: inlines(o.tag, fields), heading: inlines(o.heading, fields), details: details(o.details) };
    }
    case "primaryAction":
    case "calendar": {
      const o = obj(v, [...base, "label"], opt);
      return { id: id(o), kind, ...hidden(o), label: inlines(o.label, fields) };
    }
    case "location": {
      const o = obj(v, [...base, "map"], opt);
      return { id: id(o), kind, ...hidden(o), map: bool(o.map) };
    }
    case "text":
    case "policy": {
      const o = obj(v, [...base, "title", "body"], opt);
      return { id: id(o), kind, ...hidden(o), title: inlines(o.title, fields), body: rich(o.body, fields) };
    }
    case "preparation": {
      const o = obj(v, [...base, "title"], opt);
      return { id: id(o), kind, ...hidden(o), title: inlines(o.title, fields) };
    }
    case "formsOutstanding": {
      const o = obj(v, [...base, "title", "body", "label"], opt);
      return { id: id(o), kind, ...hidden(o), title: inlines(o.title, fields), body: rich(o.body, fields), label: inlines(o.label, fields) };
    }
    case "portal": {
      const o = obj(v, [...base, "body", "label"], opt);
      return { id: id(o), kind, ...hidden(o), body: rich(o.body, fields), label: inlines(o.label, fields) };
    }
    case "previousTime": {
      const o = obj(v, [...base, "title"], opt);
      return { id: id(o), kind, ...hidden(o), title: inlines(o.title, fields) };
    }
    case "bookAgain": {
      const o = obj(v, [...base, "body", "label"], opt);
      return { id: id(o), kind, ...hidden(o), body: rich(o.body, fields), label: inlines(o.label, fields) };
    }
    case "actionButton": {
      const o = obj(v, [...base, "action", "label"], opt);
      const action = str(o.action, 40) as ButtonAction;
      if (!(["claimOpening", "completeIntake", "openPortal"] as const).includes(action as never)) fail("button action");
      return { id: id(o), kind, ...hidden(o), action, label: inlines(o.label, fields) };
    }
    case "notice": {
      const o = obj(v, [...base, "notice"], opt);
      const notice = str(o.notice, 40) as NoticeKey;
      if (!(NOTICE_KEYS as readonly string[]).includes(notice)) fail("notice");
      return { id: id(o), kind, ...hidden(o), notice };
    }
    case "careText": {
      const o = obj(v, [...base, "source", "title"], opt);
      const source = str(o.source, 40) as CareSource;
      if (!(CARE_SOURCES as readonly string[]).includes(source)) fail("care source");
      return { id: id(o), kind, ...hidden(o), source, title: inlines(o.title, fields) };
    }
    case "review": {
      const o = obj(v, [...base, "label"], opt);
      return { id: id(o), kind, ...hidden(o), label: inlines(o.label, fields) };
    }
    case "expiry":
    case "cancellationNotice":
    case "closing": {
      const o = obj(v, base, opt);
      return { id: id(o), kind, ...hidden(o) };
    }
    default:
      return fail("bad section");
  }
}

export function parseTemplateContent(value: unknown, templateKey: TemplateKey): TemplateContent | null {
  const def = TEMPLATES[templateKey];
  const fields = new Set(def.fields);
  try {
    const o = obj(value, ["subject", "sections", "footer"]);
    const footer = obj(o.footer, ["contact"]);
    const content: TemplateContent = {
      subject: inlines(o.subject, new Set<FieldKey>(fields.has("studio.name") ? ["studio.name"] : [])),
      sections: arr(o.sections, MAX_SECTIONS).map((s) => section(s, fields)),
      footer: { contact: bool(footer.contact) },
    };
    if (content.subject.some((n) => n.type === "link")) fail("link in subject");
    if (!content.subject.some((n) => n.type === "field" || n.text.trim())) fail("empty subject");
    const ids = new Set<string>();
    for (const s of content.sections) {
      if (ids.has(s.id)) fail("duplicate section id");
      ids.add(s.id);
      if (s.hidden && !def.removableSections.includes(s.kind)) fail(`${s.kind} cannot be hidden`);
    }
    const defaults = def.defaultContent().sections;
    const slot = (s: Section) => (s.kind === "notice" ? `notice:${s.notice}` : s.kind === "actionButton" ? `actionButton:${s.action}` : s.kind === "careText" ? `careText:${s.source}` : s.kind);
    const allowed = new Map<string, SectionKind>([...defaults.map((s) => [slot(s), s.kind] as const), ["text", "text"]]);
    for (const s of content.sections) if (!allowed.has(slot(s))) fail(`${slot(s)} not in this template`);
    for (const [key, kind] of allowed) {
      const n = content.sections.filter((s) => slot(s) === key).length;
      if (kind === "text") {
        if (n > MAX_TEXT_SECTIONS) fail("too many text sections");
      } else if (n !== 1 && !(n === 0 && def.removableSections.includes(kind))) {
        fail(`${key} must appear once`);
      }
    }
    if (content.sections[0]?.kind !== "hero") fail("hero first");
    return content;
  } catch (e) {
    if (e instanceof Invalid) return null;
    throw e;
  }
}

const BRANDING_KEYS = [
  "designKey", "displayName", "primaryColor", "accentColor", "headerColor", "backgroundColor", "buttonColor",
  "buttonShape", "fontStack", "heroStyle", "headerStyle", "footerStyle", "signature", "closing",
] as const;

// Security: a logo URL is never accepted here; it is derived only from the stored, owner-prefixed logo path.
export function parseBranding(value: unknown): BrandingOverrides | null {
  try {
    const o = obj(value, [], BRANDING_KEYS);
    const out: BrandingOverrides = {};
    const oneOf = <T extends string>(v: unknown, options: ReadonlyArray<T>): T => (options.includes(v as T) ? (v as T) : fail("option"));
    const color = (v: unknown) => (typeof v === "string" && isHexColor(v) ? (v.toUpperCase() as `#${string}`) : fail("colour"));
    const signatureFields = new Set<FieldKey>(["studio.name", "studio.phone", "studio.email", "studio.website", "studio.address"]);
    if (o.designKey !== undefined) out.designKey = oneOf(o.designKey, DESIGN_KEYS);
    if (o.displayName !== undefined) out.displayName = o.displayName === null ? null : str(o.displayName, 80);
    for (const k of ["primaryColor", "accentColor", "headerColor", "backgroundColor", "buttonColor"] as const) {
      if (o[k] !== undefined) out[k] = color(o[k]);
    }
    if (o.buttonShape !== undefined) out.buttonShape = oneOf(o.buttonShape, ["square", "rounded", "pill"] as const);
    if (o.fontStack !== undefined) out.fontStack = oneOf(o.fontStack, ["sans", "serif"] as const);
    if (o.heroStyle !== undefined) out.heroStyle = oneOf(o.heroStyle, ["band", "leaves", "simple", "soft"] as const);
    if (o.headerStyle !== undefined) out.headerStyle = oneOf(o.headerStyle, ["left", "centered"] as const);
    if (o.footerStyle !== undefined) out.footerStyle = oneOf(o.footerStyle, ["simple", "detailed"] as const);
    if (o.signature !== undefined) out.signature = o.signature === null ? null : rich(o.signature, signatureFields);
    if (o.closing !== undefined) out.closing = o.closing === null ? null : rich(o.closing, signatureFields);
    return out;
  } catch (e) {
    if (e instanceof Invalid) return null;
    throw e;
  }
}
