import { escapeHtml } from "@/lib/email/escape-html";
import { clientPreheader, preheaderBlock, withTextPreheader } from "@/lib/email/preheader";
import { AA_TEXT, contrastRatio } from "./contrast";
import { parseCareText } from "./care-text";
import { BODY_FONT, type Theme } from "./designs";
import { cancellationDeadline, clockTime, deadlineLabel, durationLabel, longDate, noticePeriodLabel, resolveField, timeZoneLabel } from "./fields";
import { MANAGE_LABEL } from "./registry";
import type { ActionKey, ButtonAction, EmailData, Inline, NoticeKey, RenderedEmail, RichText, Section, TemplateContent } from "./types";

export class EmailRenderError extends Error {}

const SAFE_SCHEMES = /^(https:\/\/|mailto:|tel:)/i;

export function safeHref(href: string | null | undefined): string | null {
  const v = href?.trim();
  if (!v || /[\s"'<>`\\]/.test(v) || !SAFE_SCHEMES.test(v)) return null;
  return v;
}

function actionHref(data: EmailData, key: ActionKey): string | null {
  const v = data.actions[key]?.trim();
  if (!v) return null;
  if (safeHref(v)?.startsWith("https://")) return v;
  if (process.env.NODE_ENV !== "production" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[^\s"'<>`\\]*$/.test(v)) return v;
  return null;
}

type Out = { html: string; text: string };
const EMPTY: Out = { html: "", text: "" };

type Ctx = { data: EmailData; theme: Theme; now: Date; assetOrigin: string | null };

const OMITTABLE = new Set(["client.firstName"]);

function tidy(s: string): string {
  return s.replace(/\s+([,.!?])/g, "$1").replace(/,([.!?])/g, "$1").replace(/\s{2,}/g, " ");
}

function inlines(nodes: Inline[], ctx: Ctx): Out | null {
  let html = "";
  let text = "";
  let omitted = false;
  for (const n of nodes) {
    if (n.type === "text") {
      let h = escapeHtml(n.text);
      if (n.bold) h = `<strong>${h}</strong>`;
      if (n.italic) h = `<em>${h}</em>`;
      html += h;
      text += n.text;
    } else if (n.type === "field") {
      const v = resolveField(n.key, ctx.data);
      if (v === null && OMITTABLE.has(n.key)) {
        omitted = true;
        continue;
      }
      if (v === null) return null;
      html += escapeHtml(v);
      text += v;
    } else {
      const href = safeHref(n.href);
      const label = n.text.trim() || n.href;
      if (!href) {
        html += escapeHtml(label);
        text += label;
      } else {
        html += `<a href="${escapeHtml(href)}" style="color:${ctx.theme.ink}; text-decoration:underline;">${escapeHtml(label)}</a>`;
        text += `${label} (${href})`;
      }
    }
  }
  if (omitted) {
    html = tidy(html);
    text = tidy(text);
  }
  return text.trim() ? { html: html.trim(), text: text.trim() } : null;
}

export function plainInlines(nodes: Inline[], data: EmailData): string | null {
  let s = "";
  for (const n of nodes) {
    if (n.type === "field") {
      const v = resolveField(n.key, data);
      if (v === null && OMITTABLE.has(n.key)) continue;
      if (v === null) return null;
      s += v;
    } else s += n.text;
  }
  const clean = tidy(s).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  return clean || null;
}

const P = (ctx: Ctx, html: string, extra = "") =>
  `<p style="margin:0 0 14px 0; font-family:${BODY_FONT}; font-size:16px; line-height:1.55; color:${ctx.theme.text};${extra}">${html}</p>`;

function rich(body: RichText, ctx: Ctx): Out {
  const parts: Out[] = [];
  for (const block of body) {
    if (block.type === "divider") {
      parts.push({ html: `<hr style="border:0; border-top:1px solid ${ctx.theme.rule}; margin:18px 0;" />`, text: "----" });
    } else if (block.type === "paragraph") {
      const r = inlines(block.children, ctx);
      if (r) parts.push({ html: P(ctx, r.html), text: r.text });
    } else if (block.type === "subheading") {
      const r = inlines(block.children, ctx);
      if (r) parts.push({ html: `<p style="margin:6px 0 6px 0; font-family:${BODY_FONT}; font-size:16px; font-weight:700; color:${ctx.theme.ink};">${r.html}</p>`, text: r.text });
    } else {
      const items = block.items.map((i) => inlines(i, ctx)).filter((r): r is Out => r !== null);
      if (items.length === 0) continue;
      const tag = block.ordered ? "ol" : "ul";
      parts.push({
        html: `<${tag} style="margin:0 0 14px 0; padding-left:22px; font-family:${BODY_FONT}; font-size:16px; line-height:1.55; color:${ctx.theme.text};">${items.map((i) => `<li style="margin:0 0 4px 0;">${i.html}</li>`).join("")}</${tag}>`,
        text: items.map((i, n) => `${block.ordered ? `${n + 1}.` : "-"} ${i.text}`).join("\n"),
      });
    }
  }
  return join(parts);
}

function join(parts: Out[], sep = "\n\n"): Out {
  const kept = parts.filter((x) => x.html);
  return { html: kept.map((x) => x.html).join("\n"), text: kept.map((x) => x.text).join(sep) };
}

function block(ctx: Ctx, titleNodes: Inline[] | null, inner: Out): Out {
  if (!inner.html) return EMPTY;
  const title = titleNodes ? inlines(titleNodes, ctx) : null;
  const h3 = title ? `<h3 style="margin:0 0 6px 0; font-family:${ctx.theme.headingFont}; font-size:20px; font-weight:600; line-height:1.3; color:${ctx.theme.ink};">${title.html}</h3>` : "";
  return {
    html: `<tr><td class="hone-block" style="padding:20px 0 6px 0; border-top:1px solid ${ctx.theme.rule};">${h3}${inner.html}</td></tr>`,
    text: title ? `${title.text.toUpperCase()}\n${inner.text}` : inner.text,
  };
}

function row(html: string, pad = "0 0 6px 0"): string {
  return `<tr><td style="padding:${pad};">${html}</td></tr>`;
}

function button(ctx: Ctx, href: string, label: string): string {
  const t = ctx.theme;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px 0;"><tr><td class="hone-button" align="center" style="border-radius:${t.radius}; background:${t.button};"><a href="${escapeHtml(href)}" style="display:block; padding:14px 18px; font-family:${BODY_FONT}; font-size:16px; font-weight:700; line-height:1.2; color:${t.onButton}; text-decoration:none; text-align:center; border-radius:${t.radius};">${escapeHtml(label)} &rarr;</a></td></tr></table>`;
}

function consentFormsList(ctx: Ctx, forms: ReadonlyArray<{ title: string; updated: boolean }>): Out {
  const updated = " (updated since you signed)";
  const items = forms
    .map((f) => `<li style="margin:0 0 4px 0;">${escapeHtml(f.title)}${f.updated ? escapeHtml(updated) : ""}</li>`)
    .join("");
  return {
    html: `${P(ctx, "Consent forms to sign:", " margin-bottom:6px;")}<ul style="margin:0 0 14px 0; padding-left:20px; font-family:${BODY_FONT}; font-size:16px; line-height:1.55; color:${ctx.theme.text};">${items}</ul>`,
    text: `Consent forms to sign:\n${forms.map((f) => `- ${f.title}${f.updated ? updated : ""}`).join("\n")}`,
  };
}

function secondaryButton(ctx: Ctx, href: string, label: string): string {
  const t = ctx.theme;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px 0;"><tr><td class="hone-light" align="center" style="border-radius:${t.radius}; border:2px solid ${t.ink}; background:#FFFFFF;"><a href="${escapeHtml(href)}" style="display:block; padding:12px 18px; font-family:${BODY_FONT}; font-size:16px; font-weight:700; line-height:1.2; color:${t.ink}; text-decoration:none; text-align:center; border-radius:${t.radius};">${escapeHtml(label)}</a></td></tr></table>`;
}

function link(ctx: Ctx, href: string, label: string, arrow = false): string {
  return `<a href="${escapeHtml(href)}" style="color:${ctx.theme.ink}; text-decoration:underline;">${escapeHtml(label)}${arrow ? " &#8599;" : ""}</a>`;
}

function asset(ctx: Ctx, name: string): string | null {
  return ctx.assetOrigin ? `${ctx.assetOrigin}/email/${name}` : null;
}

// Constraint: the built-in confirmation and reminder colour, kept on light headers for parity.
const TREATMENT_TIME_MUTED = "#6B6B6B";

function hero(s: Extract<Section, { kind: "hero" }>, ctx: Ctx): Out {
  const t = ctx.theme;
  const a = ctx.data.appointment;
  const tag = inlines(s.tag, ctx);
  const heading = inlines(s.heading, ctx);
  if (!heading && !a) return EMPTY;
  const lines: string[] = [];
  const textLines: string[] = [];
  if (a) {
    const day = longDate(a.startsAt, a.timeZone);
    const time = `${clockTime(a.startsAt, a.timeZone)} ${timeZoneLabel(a.startsAt, a.timeZone)}`;
    lines.push(`<p style="margin:0; font-family:${BODY_FONT}; font-size:19px; font-weight:700; line-height:1.4; color:${t.heroText};">${escapeHtml(day)}<br/>${escapeHtml(time)}</p>`);
    textLines.push(day, time);
    const who = [
      s.details.service ? a.serviceName?.trim() : null,
      s.details.duration ? durationLabel(a.durationMinutes) : null,
      s.details.practitioner && a.practitionerName?.trim() ? `with ${a.practitionerName.trim()}` : null,
    ].filter((x): x is string => Boolean(x));
    if (who.length) {
      lines.push(`<p style="margin:6px 0 0 0; font-family:${BODY_FONT}; font-size:16px; line-height:1.5; color:${t.heroText};">${who.map(escapeHtml).join(" &middot; ")}</p>`);
      textLines.push(who.join(" · "));
    }
    const treatment = ctx.data.treatmentTimeLine?.trim();
    if (treatment) {
      const muted = t.heroStyle === "simple" || t.heroStyle === "soft" ? TREATMENT_TIME_MUTED : t.heroText;
      lines.push(`<p style="margin:14px 0 0 0; font-size:16px; line-height:1.5; font-family:Georgia, serif; font-style:italic; color:${muted};">${escapeHtml(treatment)}</p>`);
      textLines.push(`\n${treatment}`);
    }
  }
  const leaves = t.heroStyle === "leaves" ? asset(ctx, "botanical-leaves.png") : null;
  const art = leaves ? `<td class="hone-art" width="150" valign="top" align="right" style="width:150px; padding:0;"><img src="${escapeHtml(leaves)}" width="150" alt="" style="display:block; width:150px; height:auto; border:0;" /></td>` : "";
  const inner = `${tag ? `<p style="margin:0; font-family:Arial, Helvetica, sans-serif; font-size:11px; font-weight:700; letter-spacing:2px; text-transform:uppercase; color:${t.heroText};">${tag.html}</p>` : ""}${heading ? `<h1 style="margin:10px 0 20px 0; font-family:${t.headingFont}; font-size:32px; font-weight:400; line-height:1.15; letter-spacing:-0.5px; color:${t.heroText};">${heading.html}</h1>` : ""}${lines.join("")}`;
  const align = t.heroStyle === "simple" ? "center" : "left";
  return {
    html: `<tr><td class="hone-hero${contrastRatio(DARK.text, t.heroBackground) < AA_TEXT ? " hone-light" : ""}" style="background:${t.heroBackground}; padding:0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="hone-pad" align="${align}" style="padding:30px 40px; text-align:${align};">${inner}</td>${art}</tr></table></td></tr>`,
    text: [tag?.text.toUpperCase(), heading?.text, ...textLines].filter(Boolean).join("\n"),
  };
}

const BUTTON_DEFAULT: Readonly<Record<ButtonAction, string>> = {
  claimOpening: "Choose a time",
  completeIntake: "Complete intake form",
  openPortal: "Open my portal",
};

export const NOTICE_TEXT: Readonly<Record<NoticeKey, (data: EmailData) => string>> = {
  waitlistSecurity: () => "For your security, opening the link is not enough on its own. When you choose to book or decline, you will need to verify this email address.",
  waitlistOptOut: () => "If you no longer want to hear about openings, reply to this email and ask to be taken off the list.",
  waitlistNoBooking: () => "No appointment has been booked.\nNo appointment time has been reserved.\nYou don't need to submit the waitlist form again.",
  intakeIgnore: () => "If you've already completed it, you can ignore this message.",
  portalPrivacy: () => "For your privacy, the message is only shown inside the portal.",
  careDisclaimer: (data) => {
    const who = data.appointment?.practitionerName?.trim() ? `${data.appointment.practitionerName.trim()} at ${data.studio.name}` : data.studio.name;
    return `If something feels unusual or excessive, contact ${who} directly. This email is post-treatment care information, not a substitute for medical advice or emergency care.`;
  },
};

function careOut(source: string | null | undefined, ctx: Ctx): Out {
  const parts: Out[] = [];
  for (const b of parseCareText(source)) {
    if (b.kind === "para") {
      const lines = b.lines.map((l) => inlines(l, ctx)).filter((r): r is Out => r !== null);
      if (lines.length) parts.push({ html: P(ctx, lines.map((l) => l.html).join("<br/>")), text: lines.map((l) => l.text).join("\n") });
    } else {
      const items = b.items.map((i) => inlines(i, ctx)).filter((r): r is Out => r !== null);
      if (items.length) {
        parts.push({
          html: `<ul style="margin:0 0 14px 0; padding-left:22px; font-family:${BODY_FONT}; font-size:16px; line-height:1.55; color:${ctx.theme.text};">${items.map((i) => `<li style="margin:0 0 4px 0;">${i.html}</li>`).join("")}</ul>`,
          text: items.map((i) => `- ${i.text}`).join("\n"),
        });
      }
    }
  }
  return join(parts);
}

function returningClientNotice(ctx: Ctx): Out {
  const url = actionHref(ctx.data, "openPortal");
  if (!ctx.data.returningClient || !url) return EMPTY;
  const ask = `Already a client of ${ctx.data.studio.name}?`;
  const signIn = "Sign in to your client portal";
  const result = "with this email and this visit moves to your account";
  return block(ctx, null, {
    html: P(ctx, `${escapeHtml(ask)} ${link(ctx, url, signIn)} ${result}.`),
    text: `${ask} ${signIn} ${result}:\n${url}`,
  });
}

const REVIEW_PROMPT = "If you had a good experience, reviews help small businesses.";

function section(s: Section, ctx: Ctx): Out {
  const { data, theme: t } = ctx;
  const a = data.appointment;
  switch (s.kind) {
    case "hero":
      return EMPTY;
    case "primaryAction": {
      const label = plainInlines(s.label, data) ?? MANAGE_LABEL;
      const manage = actionHref(data, "manage");
      if (manage) return { html: row(button(ctx, manage, label)), text: `${label}: ${manage}` };
      const re = actionHref(data, "reschedule");
      const cancel = actionHref(data, "cancel");
      if (re || cancel) {
        const reLabel = label === MANAGE_LABEL ? "Reschedule" : label;
        const html = row([re ? button(ctx, re, reLabel) : "", cancel ? `<p style="margin:10px 0 0 0; text-align:center; font-family:${BODY_FONT}; font-size:15px;">${link(ctx, cancel, "Cancel appointment")}</p>` : ""].join(""));
        return { html, text: [re ? `${reLabel}: ${re}` : "", cancel ? `Cancel: ${cancel}` : ""].filter(Boolean).join("\n") };
      }
      const line = `To change or cancel this appointment, please contact ${data.studio.name} directly.`;
      return { html: row(P(ctx, escapeHtml(line))), text: line };
    }
    case "calendar": {
      const href = actionHref(data, "addToCalendar");
      const label = plainInlines(s.label, data) ?? "Add to calendar";
      if (!href) return EMPTY;
      return { html: row(`<p style="margin:8px 0 12px 0; text-align:center; font-family:${BODY_FONT}; font-size:15px;">${link(ctx, href, label)}</p>`), text: `${label}: ${href}` };
    }
    case "location": {
      const addr = data.studio.address?.trim();
      if (!addr) return EMPTY;
      const dir = actionHref(data, "directions");
      const map = s.map ? asset(ctx, "map-illustration.png") : null;
      const info = `<h3 style="margin:0 0 6px 0; font-family:${t.headingFont}; font-size:20px; font-weight:600; color:${t.ink};">${escapeHtml(data.studio.name)}</h3>${P(ctx, `${escapeHtml(addr).replace(/\n/g, "<br/>")}${dir ? `<br/>${link(ctx, dir, "Get directions", true)}` : ""}`)}`;
      const mapCell = map ? `<td width="170" valign="middle" style="width:170px; padding-left:12px;"><img src="${escapeHtml(map)}" width="170" alt="" style="display:block; width:170px; height:auto; border:0; border-radius:10px;" /></td>` : "";
      return block(ctx, null, {
        html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td valign="middle">${info}</td>${mapCell}</tr></table>`,
        text: `${data.studio.name}\n${addr}${dir ? `\nDirections: ${dir}` : ""}`,
      });
    }
    case "text":
      return block(ctx, s.title, rich(s.body, ctx));
    case "preparation": {
      const prep = data.preparation?.trim();
      if (!prep) return EMPTY;
      return block(ctx, s.title, { html: P(ctx, escapeHtml(prep), " white-space:pre-line;"), text: prep });
    }
    case "formsOutstanding": {
      const intakeUrl = data.intakeOutstanding ? actionHref(data, "completeIntake") : null;
      const consent = data.consentForms?.forms.length ? data.consentForms : null;
      const consentUrl = consent ? actionHref(data, consent.link === "intake" ? "completeIntake" : "openPortal") : null;
      const url = intakeUrl ?? consentUrl;
      if (!url) return EMPTY;
      const label = plainInlines(s.label, data) ?? "Complete your forms";
      const body = rich(s.body, ctx);
      const button = { html: secondaryButton(ctx, url, label), text: `${label}: ${url}` };
      if (!consent || !consentUrl) return block(ctx, s.title, { html: `${body.html}${button.html}`, text: `${body.text}\n${button.text}` });
      const list = consentFormsList(ctx, consent.forms);
      const portalLine = consentUrl !== url
        ? { html: P(ctx, link(ctx, consentUrl, "Sign these in your client portal")), text: `Sign these in your client portal: ${consentUrl}` }
        : EMPTY;
      return block(ctx, s.title, join([body, list, button, portalLine], "\n"));
    }
    case "policy": {
      const lines: string[] = [];
      if (a && data.policy) {
        const deadline = cancellationDeadline(a.startsAt, data.policy.noticeHours);
        const fee = data.policy.cancellationFee?.trim();
        if (deadline.getTime() > ctx.now.getTime()) {
          lines.push(fee
            ? `Please reschedule or cancel by ${deadlineLabel(deadline, a.timeZone)} to avoid a late cancellation fee of ${fee}.`
            : `If you need to reschedule or cancel, please do so by ${deadlineLabel(deadline, a.timeZone)}.`);
        } else if (fee) {
          lines.push(`This appointment is now inside ${data.studio.name}'s ${noticePeriodLabel(data.policy.noticeHours)} cancellation notice period, so a late cancellation fee of ${fee} may apply.`);
        }
        const noShow = data.policy.noShowFee?.trim();
        if (noShow) lines.push(`A missed appointment may be charged a fee of ${noShow}.`);
      }
      const canChange = ["manage", "reschedule", "cancel"].some((k) => actionHref(data, k as ActionKey));
      const extra = canChange ? rich(s.body, ctx) : EMPTY;
      return block(ctx, s.title, join([extra, ...lines.map((l) => ({ html: P(ctx, escapeHtml(l)), text: l }))], "\n"));
    }
    case "portal": {
      const url = actionHref(data, "openPortal");
      if (!url) return EMPTY;
      if (data.returningClient) return returningClientNotice(ctx);
      const label = plainInlines(s.label, data) ?? "Open your client portal";
      const body = rich(s.body, ctx);
      return block(ctx, null, { html: `${body.html}${P(ctx, link(ctx, url, label))}`, text: `${body.text}\n${label}: ${url}` });
    }
    case "previousTime": {
      const before = data.change?.previousStartsAt;
      if (!a || !before) return EMPTY;
      const line = `${longDate(before, a.timeZone)} at ${clockTime(before, a.timeZone)} ${timeZoneLabel(before, a.timeZone)}`;
      return block(ctx, s.title, { html: P(ctx, `<s>${escapeHtml(line)}</s>`), text: `Previously: ${line}` });
    }
    case "cancellationNotice": {
      const by = data.change?.cancelledBy;
      const line = by === "client"
        ? "You cancelled this appointment. Nothing else is needed from you."
        : by === "studio"
          ? `${data.studio.name} cancelled this appointment. If you have questions, please contact ${data.studio.name}.`
          : "This appointment is cancelled.";
      const reason = data.change?.reason?.trim();
      if (!reason) return { html: row(P(ctx, escapeHtml(line))), text: line };
      return { html: row(`${P(ctx, escapeHtml(line))}${P(ctx, escapeHtml(`Reason: ${reason}`))}`), text: `${line}\n\nReason: ${reason}` };
    }
    case "bookAgain": {
      const url = actionHref(data, "bookAgain");
      if (!url) return EMPTY;
      const label = plainInlines(s.label, data) ?? "Book a new appointment";
      const body = rich(s.body, ctx);
      return block(ctx, null, { html: `${body.html}${button(ctx, url, label)}`, text: `${body.text}\n${label}: ${url}` });
    }
    case "actionButton": {
      const href = actionHref(data, s.action);
      if (!href) return EMPTY;
      if (s.action === "claimOpening") {
        const label = BUTTON_DEFAULT.claimOpening;
        const paste = P(ctx, `Or paste this link into your browser:<br/>${link(ctx, href, href)}`, ` font-size:13px; color:${t.muted}; word-break:break-all;`);
        return { html: row(button(ctx, href, label) + paste), text: `${label}: ${href}` };
      }
      const label = plainInlines(s.label, data) ?? BUTTON_DEFAULT[s.action];
      return { html: row(button(ctx, href, label)), text: `${label}: ${href}` };
    }
    case "notice": {
      const line = NOTICE_TEXT[s.notice](data);
      return { html: row(P(ctx, escapeHtml(line).replace(/\n/g, "<br/>"), ` font-size:14px; color:${t.muted};`)), text: line };
    }
    case "expiry": {
      const line = `This invitation expires ${data.expiresLabel?.trim() || "the time stated by the studio"}.`;
      return { html: row(P(ctx, escapeHtml(line))), text: line };
    }
    case "careText":
      return block(ctx, s.title, careOut(data.postcare?.[s.source], ctx));
    case "review": {
      const url = data.postcare?.reviewUrl?.trim();
      const href = url && safeHref(url)?.startsWith("https://") ? url : null;
      if (!href) return EMPTY;
      const prompt = data.postcare?.reviewPrompt?.trim() || REVIEW_PROMPT;
      const label = plainInlines(s.label, data) ?? "Leave a review";
      return { html: row(P(ctx, `${escapeHtml(prompt)} ${link(ctx, href, label)}.`)), text: `${prompt} ${label}: ${href}` };
    }
    case "closing": {
      const closing = t.closing ? rich(t.closing, ctx) : EMPTY;
      const signature = t.signature ? rich(t.signature, ctx) : EMPTY;
      return block(ctx, null, join([closing, signature], "\n"));
    }
  }
}

function header(ctx: Ctx): Out {
  const t = ctx.theme;
  const align = t.headerStyle === "centered" ? "center" : "left";
  const logo = safeHref(t.logoUrl);
  const name = escapeHtml(t.displayName);
  const html = logo
    ? `<img src="${escapeHtml(logo)}" alt="${name}" height="60" style="display:inline-block; height:60px; width:auto; max-width:80%; border:0; font-family:${t.headingFont}; font-size:23px; color:${t.headerText};" /><div style="margin-top:8px; font-family:Arial, Helvetica, sans-serif; font-size:14px; color:${t.headerText};">${name}</div>`
    : `<span style="font-family:${t.headingFont}; font-size:23px; font-weight:600; color:${t.headerText};">${name}</span>`;
  return {
    html: `<tr><td class="hone-header hone-pad" align="${align}" style="padding:24px 40px; background:${t.headerBackground}; text-align:${align};">${html}</td></tr>`,
    text: t.displayName,
  };
}

function footer(ctx: Ctx, showContact: boolean): Out {
  const { data, theme: t } = ctx;
  const html: string[] = [];
  const text: string[] = [];
  if (showContact) {
    const items: Array<[string, string]> = [];
    const email = data.studio.email?.trim();
    const phone = data.studio.phone?.trim();
    const web = data.studio.website?.trim();
    if (email && safeHref(`mailto:${email}`)) items.push([link(ctx, `mailto:${email}`, email), email]);
    if (phone) items.push([escapeHtml(phone), phone]);
    if (web && safeHref(web)) items.push([link(ctx, web, web.replace(/^https:\/\//i, "").replace(/\/$/, "")), web]);
    if (items.length) {
      html.push(items.map((i) => i[0]).join(" &middot; "));
      text.push(items.map((i) => i[1]).join(" · "));
    }
  }
  if (t.footerStyle === "detailed" && data.studio.address?.trim()) {
    const line = `${data.studio.name}, ${data.studio.address.trim().replace(/\n/g, ", ")}`;
    html.push(escapeHtml(line));
    text.push(line);
  }
  const prefs = actionHref(data, "managePreferences");
  if (prefs) {
    html.push(link(ctx, prefs, "Email and text preferences"));
    text.push(`Email and text preferences: ${prefs}`);
  }
  if (data.bookingReference?.trim()) {
    html.push(`<span style="font-size:12px; color:${t.muted};">Booking reference ${escapeHtml(data.bookingReference.trim())}</span>`);
    text.push(`Booking reference ${data.bookingReference.trim()}`);
  }
  html.push(`<span style="font-size:12px; color:${t.muted};">Powered by <span style="font-family:Georgia, serif; font-weight:700; font-size:15px;">hone</span></span>`);
  text.push("Powered by Hone");
  return {
    html: `<tr><td class="hone-footer hone-pad" align="center" style="padding:24px 40px; background:${t.tint}; font-family:${BODY_FONT}; font-size:14px; line-height:1.9; color:${t.ink}; text-align:center;">${html.join("<br/>")}</td></tr>`,
    text: text.join("\n"),
  };
}

const DARK = { page: "#121513", surface: "#1C201E", text: "#E8ECEA", muted: "#B4BBB7", link: "#CFE3DA" } as const;

function darkRules(t: Theme): string {
  const rules = (bg: string, fg: string) => [
    `${bg}.hone-page { background: ${DARK.page} !important; }`,
    `${bg}.hone-card, ${bg}.hone-header, ${bg}.hone-footer, ${bg}.hone-light { background: ${DARK.surface} !important; }`,
    `${bg}.hone-button { background: ${t.button} !important; }`,
    `${bg}.hone-light { border-color: ${DARK.link} !important; }`,
    `${["p", "h3", "li"].map((x) => `${fg}.hone-card ${x}`).join(", ")}, ${fg}.hone-main h1, ${fg}.hone-light h1, ${fg}.hone-header span, ${fg}.hone-header div, ${fg}.hone-footer { color: ${DARK.text} !important; }`,
    `${fg}.hone-footer span { color: ${DARK.muted} !important; }`,
    `${fg}.hone-card a { color: ${DARK.link} !important; }`,
    `${fg}.hone-card .hone-button a { color: ${t.onButton} !important; }`,
  ].join(" ");
  return `@media (prefers-color-scheme: dark) { ${rules("", "")} }\n${rules("[data-ogsb] ", "[data-ogsc] ")}`;
}

function documentHtml({ theme, subject, studioName, testBanner, rows }: { theme: Theme; subject: string; studioName: string; testBanner: string; rows: string }): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="color-scheme" content="light dark" /><meta name="supported-color-schemes" content="light dark" /><title>${escapeHtml(subject)}</title>
<style>
@media (max-width: 620px) { .hone-pad { padding-left: 22px !important; padding-right: 22px !important; } .hone-main { padding: 20px 22px !important; } .hone-outer { padding: 0 !important; } .hone-art { display: none !important; } h1 { font-size: 28px !important; } }
${darkRules(theme)}
</style></head>
<body class="hone-page" style="margin:0; padding:0; background:${theme.page};">
${preheaderBlock(clientPreheader(studioName))}
<table role="presentation" class="hone-page" width="100%" cellpadding="0" cellspacing="0" style="background:${theme.page};"><tr><td class="hone-outer" align="center" style="padding:28px 12px;">
<table role="presentation" class="hone-card" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px; background:${theme.card}; border-radius:14px; overflow:hidden;">
${testBanner}${rows}
</table>
</td></tr></table>
</body></html>`;
}

const TEST_BANNER_TEXT = "TEST EMAIL. Sample data only. Not sent to a client.";
function testBannerRow(test: boolean): string {
  return test
    ? `<tr><td style="padding:10px 40px; background:#FFF4CC; font-family:${BODY_FONT}; font-size:13px; font-weight:700; color:#5C4400; text-align:center;">${TEST_BANNER_TEXT}</td></tr>`
    : "";
}

export type LockedFrameInput = { theme: Theme; data: EmailData; subject: string; mainHtml: string; assetOrigin?: string | null };

export function renderLockedFrame({ theme, data, subject, mainHtml, assetOrigin = null }: LockedFrameInput): string {
  const ctx: Ctx = { data, theme, now: new Date(0), assetOrigin };
  const rows = `${header(ctx).html}\n<tr><td class="hone-main" style="padding:28px 40px;">${mainHtml}</td></tr>\n${footer(ctx, true).html}`;
  return documentHtml({ theme, subject: data.test ? `[TEST] ${subject}` : subject, studioName: data.studio.name, testBanner: testBannerRow(data.test), rows });
}

export function lockedParagraph(theme: Theme, html: string, extra = ""): string {
  return `<p style="margin:0 0 16px 0; font-family:${BODY_FONT}; font-size:16px; line-height:1.6; color:${theme.ink};${extra}">${html}</p>`;
}

export function lockedButton(theme: Theme, href: string, label: string): string {
  return button({ theme } as Ctx, href, label);
}

export type RenderInput = {
  content: TemplateContent;
  theme: Theme;
  data: EmailData;
  now?: Date;
  assetOrigin?: string | null;
};

export const SUBJECT_FIELDS: ReadonlySet<string> = new Set(["studio.name"]);

export function renderEmail({ content, theme, data, now = new Date(), assetOrigin = null }: RenderInput): RenderedEmail {
  if (content.subject.some((n) => n.type === "link" || (n.type === "field" && !SUBJECT_FIELDS.has(n.key)))) {
    throw new EmailRenderError("subject_field_not_allowed");
  }
  const ctx: Ctx = { data, theme, now, assetOrigin: assetOrigin && /^https:\/\/[^/\s"'<>]+$/.test(assetOrigin) ? assetOrigin : null };
  const subjectCore = plainInlines(content.subject, data);
  if (!subjectCore) throw new EmailRenderError("subject_unresolved");
  const subject = data.test ? `[TEST] ${subjectCore}` : subjectCore;

  const visible = content.sections.filter((s) => !s.hidden);
  const heroSection = visible.find((s): s is Extract<Section, { kind: "hero" }> => s.kind === "hero");
  const top = heroSection ? hero(heroSection, ctx) : EMPTY;
  const parts = visible.map((s) => section(s, ctx));
  if (!visible.some((s) => s.kind === "portal")) {
    const closing = visible.findIndex((s) => s.kind === "closing");
    parts.splice(closing < 0 ? parts.length : closing, 0, returningClientNotice(ctx));
  }
  const body = join(parts);
  if (!top.html && !body.html) throw new EmailRenderError("empty_body");
  const head = header(ctx);
  const foot = footer(ctx, content.footer.contact);
  const testBanner = data.test
    ? `<tr><td style="padding:10px 40px; background:#FFF4CC; font-family:${BODY_FONT}; font-size:13px; font-weight:700; color:#5C4400; text-align:center;">TEST EMAIL. Sample data only. Not sent to a client.</td></tr>`
    : "";

  const html = documentHtml({ theme, subject, studioName: data.studio.name, testBanner, rows: `${head.html}
${top.html}
<tr><td class="hone-main" style="padding:22px 40px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">
${body.html}
</table></td></tr>
${foot.html}` });

  const bodyText = [data.test ? "TEST EMAIL. Sample data only. Not sent to a client." : "", head.text, top.text, body.text, foot.text]
    .filter(Boolean)
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim() + "\n";
  const text = withTextPreheader(bodyText, clientPreheader(data.studio.name));
  return { subject, html, text };
}
