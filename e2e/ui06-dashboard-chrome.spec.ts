import { test, expect, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedE2eStudio, seedE2eDashboardMemoryClient, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { ensureLastVisitDetailsOpen } from "./helpers/last-visit-details";

const WIDTHS = [
  { name: "phone", width: 390, height: 844 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "laptop", width: 1440, height: 900 },
] as const;

async function addSecondArea(studioId: string, clientId: string): Promise<void> {
  const rows = await sql<{ id: string }>(
    `select s.id from public.sessions s
      where s.client_id = $1 and s.studio_id = $2
      order by s.started_at desc limit 1`,
    [clientId, studioId],
  );
  const sessionId = rows[0]?.id;
  if (!sessionId) throw new Error("fixture: no prior session to attach a second area to");

  const blockId = randomUUID();
  await sql(
    `insert into public.session_blocks
       (id, studio_id, session_id, sort_order, primary_area, side, mode, apilus_modality,
        energy_level, minutes_performed, machine_frequency, probe_label,
        caution_for_next_session, caution_note)
     values ($1,$2,$3,2,'Chin','right','thermolysis','Synchro',
        7, 15, '27.12 MHz', 'Ballet · Gold · Two-piece · F3 Short', false, null)`,
    [blockId, studioId, sessionId],
  );
  await sql(
    `insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order)
     values ($1,$2,$3,'Chin','right',0)`,
    [randomUUID(), studioId, blockId],
  );
  await sql(
    `insert into public.electrolysis_entries
       (id, session_id, block_id, area, areas, mode, energy_level, minutes_performed,
        machine_frequency, hairs_treated)
     values ($1,$2,$3,'Chin',array['Chin']::text[],'thermo',7,15,'27.12 MHz',30)`,
    [randomUUID(), sessionId, blockId],
  );
}

async function openDashboardMemory(page: Page) {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eDashboardMemoryClient(seed, {
    cautionNote: "E2E caution: watch the upper lip for reactive erythema.",
    nextVisitNote: "E2E next visit: drop to 3.5s dwell if reaction persists.",
  });
  await addSecondArea(seed.studioId, clientId);
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  const toggle = page.getByTestId("dashboard-memory-toggle").first();
  if (await toggle.count()) await ensureLastVisitDetailsOpen(toggle);
  return seed;
}

const AREA_HEADING = '[data-testid="prep-area-label"]';

async function areaHeadings(card: Locator): Promise<string[]> {
  return card.locator(AREA_HEADING).evaluateAll((els) => els.map((e) => (e.textContent ?? "").trim()));
}

async function labelReport(
  card: Locator,
): Promise<Array<{ text: string; visible: boolean; reason: string; w: number; h: number }>> {
  return card.evaluate((root: Element) => {
    const alphaOf = (colour: string): number => {
      const s = colour.trim().toLowerCase();
      if (s === "transparent") return 0;
      const slash = s.match(/\/\s*([0-9.]+%?)\s*\)$/);
      if (slash) {
        const raw = slash[1];
        return raw.endsWith("%") ? parseFloat(raw) / 100 : parseFloat(raw);
      }
      const fn = s.match(/^[a-z]+\(([^)]*)\)$/);
      if (fn) {
        const parts = fn[1].split(",").map((x) => x.trim());
        if (parts.length === 4) {
          const raw = parts[3];
          return raw.endsWith("%") ? parseFloat(raw) / 100 : parseFloat(raw);
        }
      }
      return 1;
    };

    return Array.from(
      root.querySelectorAll('[data-testid="prep-area-label"]'),
    ).map((el) => {
      const e = el as HTMLElement;
      const cs = getComputedStyle(e);
      const r = e.getBoundingClientRect();

      const supported = typeof e.checkVisibility === "function";
      const painted = supported
        ? e.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
            contentVisibilityAuto: true,
          })
        : false;

      const alpha = alphaOf(cs.color);
      const boxed = r.width > 0 && r.height > 0;

      const why: string[] = [];
      if (!supported) why.push("checkVisibility UNSUPPORTED");
      if (!painted) why.push(`unpainted (display ${cs.display}, visibility ${cs.visibility}, own opacity ${cs.opacity})`);
      if (!boxed) why.push(`zero box ${Math.round(r.width)}x${Math.round(r.height)}`);
      if (alpha === 0) why.push(`transparent text (${cs.color})`);

      return {
        text: (e.textContent ?? "").trim(),
        visible: supported && painted && boxed && alpha > 0,
        reason: why.join("; "),
        w: r.width,
        h: r.height,
      };
    });
  });
}

function missingRequired(
  report: Array<{ text: string; visible: boolean; reason?: string }>,
  required: readonly string[],
): string[] {
  const out: string[] = [];
  for (const want of required) {
    const exact = report.filter(
      (r) => r.text.toLowerCase() === want.toLowerCase(),
    );
    if (exact.length === 0) out.push(`${want}: ABSENT`);
    else if (!exact.some((r) => r.visible)) {
      const why = exact.map((r) => r.reason).filter(Boolean).join(" | ");
      out.push(`${want}: present but NOT PAINTED${why ? ` — ${why}` : ""}`);
    }
  }
  return out;
}

for (const vp of WIDTHS) {
  test.describe(`UI-06 at ${vp.name} (${vp.width}px)`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("no horizontal overflow after flattening", async ({ page }) => {
      await openDashboardMemory(page);
      const card = page.getByTestId("appointment-prep-memory").first();
      await expect(card).toBeVisible({ timeout: 20_000 });
      const seededRows = page.getByTestId("prep-setup-area");
      await expect(seededRows.first()).toBeVisible({ timeout: 20_000 });
      expect(
        await seededRows.count(),
        "fixture must seed two areas so the flattened rows are actually on screen",
      ).toBeGreaterThanOrEqual(2);

      const result = await page.evaluate(() => {
        const doc =
          document.documentElement.scrollWidth - document.documentElement.clientWidth;
        const subject = document.querySelector('[data-testid="appointment-prep-memory"]');
        const clipped: string[] = [];
        if (subject) {
          const nodes: Element[] = [subject, ...Array.from(subject.querySelectorAll("*"))];
          let up = subject.parentElement;
          while (up && up !== document.body) {
            nodes.push(up);
            up = up.parentElement;
          }
          for (const el of nodes) {
            if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) {
              clipped.push(
                `${el.tagName}.${String(el.className).slice(0, 48)} ${el.scrollWidth}>${el.clientWidth}`,
              );
            }
          }
        }
        return { doc, clipped };
      });
      expect(result.doc, `${vp.name} scrolls sideways by ${result.doc}px`).toBeLessThanOrEqual(0);
      expect(
        result.clipped,
        `${vp.name} horizontally clipped: ${result.clipped.join(" | ")}`,
      ).toEqual([]);
    });

    test("flattened rows are still separated by a PAINTED divider", async ({ page }) => {
      await openDashboardMemory(page);
      const rows = page.getByTestId("prep-setup-area");
      await expect(rows.first()).toBeVisible({ timeout: 20_000 });
      expect(
        await rows.count(),
        "fixture must seed two areas so separation is observable",
      ).toBeGreaterThanOrEqual(2);

      const painted = await rows.first().evaluate((el) => {
        const row = el as HTMLElement;
        const next = row.nextElementSibling as HTMLElement | null;
        const read = (e: HTMLElement) => {
          const cs = getComputedStyle(e);
          return {
            top: parseFloat(cs.borderTopWidth || "0"),
            bottom: parseFloat(cs.borderBottomWidth || "0"),
            topColour: cs.borderTopColor,
            bottomColour: cs.borderBottomColor,
          };
        };
        return { first: read(row), second: next ? read(next) : null };
      });
      expect(painted.second, "needs a second row to separate from").not.toBeNull();

      const bottomOfFirst = painted.first.bottom;
      const topOfSecond = painted.second!.top;
      expect(
        Math.max(bottomOfFirst, topOfSecond),
        `no painted rule between rows (bottom=${bottomOfFirst}, top=${topOfSecond})`,
      ).toBeGreaterThan(0);

      const colour = bottomOfFirst > 0 ? painted.first.bottomColour : painted.second!.topColour;
      expect(colour).not.toBe("rgba(0, 0, 0, 0)");
      expect(colour).not.toBe("transparent");
    });

    test("sections stay distinguishable — each area has its own painted heading, with its settings and the notes under it", async ({
      page,
    }) => {
      await openDashboardMemory(page);
      const card = page.getByTestId("appointment-prep-memory").first();
      await expect(card).toBeVisible({ timeout: 20_000 });

      await expect(page.getByTestId("dashboard-memory-toggle").first()).toHaveAttribute("aria-expanded", "true");

      const headings = await areaHeadings(card);
      expect(headings.length, "fixture seeds two areas, so the card must show two headings").toBeGreaterThanOrEqual(2);
      expect(new Set(headings).size, "each area has its own distinct heading").toBe(headings.length);
      const report = await labelReport(card);
      const missing = missingRequired(report, headings);
      expect(
        missing,
        `area headings not satisfied: ${missing.join(" | ")} — saw: ${report.map((r) => `"${r.text}"${r.visible ? "" : "(hidden)"}`).join(", ")}`,
      ).toEqual([]);

      const rows = page.getByTestId("prep-setup-area");
      expect(await rows.count()).toBe(headings.length);
      for (let i = 0; i < headings.length; i++) {
        const row = rows.nth(i);
        await expect(row.getByTestId("prep-area-label")).toHaveText(headings[i]);
        const text = (await row.innerText()).replace(headings[i], "").trim();
        expect(text.length, `"${headings[i]}" must show its settings or outcome under the heading`).toBeGreaterThan(0);
      }

      await expect(card.getByTestId("prep-note-item").first()).toContainText("watch the upper lip for reactive erythema");

      expect(report.map((r) => r.text.toLowerCase())).not.toContain("last treatment");

      const h = await rows.first().evaluate((el) => (el as HTMLElement).offsetHeight);
      expect(h, "flattened row collapsed").toBeGreaterThan(16);
    });
  });
}

test.describe("UI-06 motion", () => {
  test("the memory cards introduce NO transition or animation", async ({ page }) => {
    await openDashboardMemory(page);
    const card = page.getByTestId("appointment-prep-memory").first();
    await expect(card).toBeVisible({ timeout: 20_000 });

    const moving = await card.evaluate((root) => {
      const all = [root, ...Array.from(root.querySelectorAll("*"))];
      return all.filter((el) => {
        const cs = getComputedStyle(el as HTMLElement);
        const dur = (cs.transitionDuration || "0s")
          .split(",")
          .some((d) => parseFloat(d) > 0);
        const anim = cs.animationName !== "none" && cs.animationName !== "";
        return dur || anim;
      }).length;
    });
    expect(moving, `${moving} element(s) in the card animate`).toBe(0);
  });
});

test.describe("UI-06 label proof: negative control", () => {
  const MUTATIONS = [
    { name: "display:none", kind: "display", mustSay: ["unpainted", "display none"], mustNotSay: [] },
    {
      name: "opacity:0 on the label itself",
      kind: "self-opacity",
      mustSay: ["unpainted", "own opacity 0"],
      mustNotSay: [],
    },
    {
      name: "opacity:0 on an ANCESTOR (label still computes opacity 1)",
      kind: "ancestor-opacity",
      mustSay: ["unpainted", "own opacity 1"],
      mustNotSay: [],
    },
    {
      name: "text-transparent (painted box, unpainted glyphs)",
      kind: "transparent-text",
      mustSay: ["transparent text"],
      mustNotSay: ["unpainted"],
    },
  ] as const;

  test("each way of unpainting ONE required label turns the proof RED, and only for that label", async ({
    page,
  }) => {
    await openDashboardMemory(page);
    const card = page.getByTestId("appointment-prep-memory").first();
    await expect(card).toBeVisible({ timeout: 20_000 });

    const headings = await areaHeadings(card);
    expect(headings.length).toBeGreaterThanOrEqual(2);
    const TARGET_TEXT = headings[0];
    const TARGET = TARGET_TEXT.toLowerCase();
    const OTHERS = headings.slice(1);

    for (const mutation of MUTATIONS) {
      expect(
        missingRequired(await labelReport(card), headings),
        `baseline must hold before "${mutation.name}"`,
      ).toEqual([]);

      const applied = await card.evaluate(
        (root: Element, args: { kind: string; text: string }) => {
          const kind = args.kind;
          const el = Array.from(root.querySelectorAll('[data-testid="prep-area-label"]')).find(
            (e) => (e.textContent ?? "").trim() === args.text,
          ) as HTMLElement | undefined;
          if (!el) return null;
          if (kind === "display") el.style.display = "none";
          else if (kind === "self-opacity") el.style.opacity = "0";
          else if (kind === "transparent-text") el.classList.add("text-transparent");
          else if (kind === "ancestor-opacity") {
            const wrap = document.createElement("div");
            wrap.setAttribute("data-e2e-dim-wrapper", "1");
            wrap.style.opacity = "0";
            el.parentElement?.insertBefore(wrap, el);
            wrap.appendChild(el);
          }
          const cs = getComputedStyle(el);
          return {
            text: (el.textContent ?? "").trim(),
            ownOpacity: cs.opacity,
            ownColour: cs.color,
          };
        },
        { kind: mutation.kind, text: TARGET_TEXT },
      );
      expect(applied, `fixture: the label to unpaint must exist (${mutation.name})`).toBeTruthy();
      expect(applied!.text).toBe(TARGET_TEXT);

      if (mutation.kind === "ancestor-opacity") {
        expect(
          applied!.ownOpacity,
          "ancestor case must leave the label's OWN computed opacity at 1",
        ).toBe("1");
      }
      if (mutation.kind === "transparent-text") {
        expect(
          applied!.ownColour,
          "text-transparent must actually resolve to a zero-alpha colour",
        ).toBe("rgba(0, 0, 0, 0)");
      }

      const after = missingRequired(await labelReport(card), headings);

      expect(
        after.some((m) => m.startsWith(TARGET_TEXT)),
        `"${mutation.name}" must be detected — saw: ${JSON.stringify(after)}`,
      ).toBe(true);
      for (const other of OTHERS) expect(after.some((m) => m.startsWith(other))).toBe(false);

      const report = await labelReport(card);
      const byText = (t: string) => report.find((r) => r.text.toLowerCase() === t);

      const target = byText(TARGET);
      expect(target, "the unpainted label is still in the DOM").toBeTruthy();
      expect(
        target!.visible,
        `but it must not count as visible — reason: ${target!.reason}`,
      ).toBe(false);
      expect(target!.reason, `${mutation.name} must be explained`).not.toBe("");
      for (const phrase of mutation.mustSay) {
        expect(
          target!.reason,
          `"${mutation.name}" must be caught by the leg that says "${phrase}" — reason was: ${target!.reason}`,
        ).toContain(phrase);
      }
      for (const phrase of mutation.mustNotSay) {
        expect(
          target!.reason,
          `"${mutation.name}" must NOT be caught via "${phrase}" — that leg is blind to it, so this would mean the control stopped testing what it claims. Reason was: ${target!.reason}`,
        ).not.toContain(phrase);
      }

      for (const other of OTHERS) {
        expect(byText(other.toLowerCase())?.visible, `untouched heading "${other}" stays visible`).toBe(true);
      }
      await expect(page.getByText("Last treatment", { exact: true }).first()).toBeVisible();

      await card.evaluate((root: Element, args: { kind: string; text: string }) => {
        const kind = args.kind;
        const el = Array.from(root.querySelectorAll('[data-testid="prep-area-label"]')).find(
          (e) => (e.textContent ?? "").trim() === args.text,
        ) as HTMLElement | undefined;
        if (!el) return;
        if (kind === "display") el.style.display = "";
        else if (kind === "self-opacity") el.style.opacity = "";
        else if (kind === "transparent-text") el.classList.remove("text-transparent");
        else if (kind === "ancestor-opacity") {
          const wrap = el.closest("[data-e2e-dim-wrapper]") as HTMLElement | null;
          if (wrap?.parentElement) {
            wrap.parentElement.insertBefore(el, wrap);
            wrap.remove();
          }
        }
      }, { kind: mutation.kind, text: TARGET_TEXT });
    }

    expect(
      missingRequired(await labelReport(card), headings),
      "all mutations must be reverted",
    ).toEqual([]);
  });
});
