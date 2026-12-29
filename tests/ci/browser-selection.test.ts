import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
// @ts-expect-error - .mjs utilities ship without type declarations
import { selectBrowserGroups, specsForGroups, BROWSER_GROUPS, EXTENDED, EXTENDED_SHARDS, BROWSER_WORKERS, browserShardTotal, TARGETED_SPECS_PER_SHARD } from "../../scripts/browser-groups.mjs";
// @ts-expect-error - .mjs utilities ship without type declarations
import { buildPlan } from "../../scripts/ci-plan.mjs";

type Sel = { groups: string[]; extended: boolean; reason: string };
const sel = (...files: string[]) => selectBrowserGroups(files) as Sel;
const plan = (...files: string[]) => buildPlan(files) as ReturnType<typeof buildPlan>;
const laneRuns = (p: ReturnType<typeof plan>, name: string) =>
  (p.lanes as Array<{ lane: string; run: boolean }>).find((l) => l.lane.startsWith(name))?.run;

describe("browser group manifest integrity", () => {
  it("every group documents its purpose", () => {
    for (const [name, def] of Object.entries(BROWSER_GROUPS as Record<string, { description: string }>)) {
      expect(def.description.length, `${name} needs a description`).toBeGreaterThan(10);
    }
  });
});

// ---------------------------------------------------------------------------
// The ten acceptance cases, table-driven.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Timeout-margin fix (fix/targeted-browser-timeout-margin): this PR changes ONLY
// the targeted shard's hard timeout. These pins prove it changed no selection.
// ---------------------------------------------------------------------------

describe("browser selection is UNCHANGED by the timeout-margin fix", () => {
  it("the group set is exactly the ten existing groups", () => {
    expect(Object.keys(BROWSER_GROUPS as Record<string, unknown>).sort()).toEqual([
      "booking",
      "calendar",
      "google",
      "intake",
      "marketing",
      "owner_admin",
      "portal",
      "responsive",
      "sessions",
      "smoke",
    ]);
  });

  it("maps every spec and preserves the expected targeted selection", () => {
    const mapped = Object.values(BROWSER_GROUPS as Record<string, { specs: string[] }>).flatMap(
      (g) => g.specs,
    );
    // 58 since practitioner-assisted-intake.spec.ts joined the intake group
    // (57 after PR #518 added intake-electrolysis-acknowledgement.spec.ts).
    // 64 with B7's public-cancel-policy-change.spec.ts mapped into `portal`
    // (63 before it). 65 with the Chloe D1 dashboard-treatment-memory-inline
    // spec mapped into `sessions` (#565), and 66 with repeat-client-fast-
    // charting.spec.ts mapped into `sessions` too (#564, this branch).
    //
    // RECONCILED ACROSS BOTH BRANCHES. #565 and #564 were developed in parallel
    // and BOTH added one e2e spec, so both bumped this literal from 64 to 65 —
    // the same text, on the same line, for different reasons. Git merges an
    // identical edit on both sides WITHOUT a conflict, so a hard-coded count
    // here would have merged clean and silently claimed 65 when the disk had
    // 66. That is exactly the failure this assertion exists to catch, and it
    // would have been the assertion telling the lie.
    //
    // So the count is DERIVED from the disk. It cannot drift, cannot be
    // half-merged, and it still catches the one direction that matters: a spec
    // on disk that no group maps, which would silently never run.
    const onDisk = readdirSync("e2e").filter((f) => f.endsWith(".spec.ts"));
    expect(mapped).toHaveLength(onDisk.length);
    expect([...mapped].sort()).toEqual([...onDisk].sort());
    // The exact selection that was cancelled twice at the old 10-minute
    // ceiling (28), plus ONE spec from #565 and ONE from #564, both of which
    // joined `sessions`, ONE more from the 0181 multi-studio session-start
    // regression, and now ONE from 0183 client budget context — the Budget
    // card is a peer section of Consultation & Skin/Hair, so it also joined
    // `sessions`. Hence 32. Now 33: the Chloe Today-row pass
    // (dashboard-current-client-card-status.spec.ts) joined `sessions`
    // alongside the other Dashboard Today specs. Now 34: Chloe's day
    // navigation (dashboard-day-navigation.spec.ts) joined `sessions` for the
    // same reason — it drives the same Today roster. Now 35: the selected-day
    // preparation spec (dashboard-selected-day-prep.spec.ts) joined for the
    // same reason.
    //
    // This literal is a DELIBERATE COST PIN for the targeted lane, not a
    // migration-style "trip on the next one" pin: the targeted browser lane
    // has been cancelled at its ceiling before, so a spec joining this
    // selection must be a visible decision rather than a silent +1.
    // Now 36: dashboard-all-pinned-notes.spec.ts joined for the same reason —
    // it drives the same Today roster (all pinned notes + the Chart session
    // action). Recorded as a DECISION, per the note above: the targeted lane
    // has a ~6 min target against a 15 min ceiling, and this adds one spec with
    // two short cases, so the margin is not the concern here — the visibility
    // is.
    // Now 37: ui06-dashboard-chrome.spec.ts joined `sessions`, and unlike the
    // UI-04 spec — which was deliberately kept OUT of this selection because
    // app/(app)/clients/** matches no PATH_TO_GROUP pattern and so gained no
    // targeting from membership — this one earns its place: PATH_TO_GROUP maps
    // /treatment[-_]?memory/i to `sessions`, and the three cards it proves ARE
    // the treatment-memory surface. A diff to them selects this group, so the
    // spec runs in the lane that can actually break it.
    //
    // RECORDED AS A DECISION, per the note above. Cost: 10 cases (three
    // viewports x three assertions, plus one motion check) at roughly 4-5s
    // each, so about 45s against a ~6 min target and a 15 min ceiling. The
    // margin is not the concern; the visibility is.
    //
    // Now 38: SESSION-START-01's modality-acknowledgement proof joined
    // `sessions` because /clients/[id]/sessions/new is a sessions route.
    // RECORDED AS A DECISION, per the note above. Cost: EIGHT executed cases
    // (seven test() declarations, one of which loops over desktop and 390px),
    // at roughly 4-8s each — the three that hold the server action are the slow
    // ones by design. That is well under a minute against a ~6 min target and a
    // 15 min ceiling, so the margin is not the concern; the visibility is.
    //
    // The count was prose-only and said "three" through several revisions of
    // this slice while the file already ran seven. A cost pin whose NUMBER is
    // asserted and whose DESCRIPTION is not will drift exactly this way, so the
    // description is now stated in terms a reader can check against the file.
    //
    // Now 39: SESSION-START-01 slice 2A's measurement rig joined `sessions`
    // because it drives that journey. RECORDED AS A DECISION per the note above,
    // with the cost explicitly ZERO: the spec skips itself unless
    // HONE_PERF_TIMING=1, so the lane gains a selection entry and no runtime.
    //
    // Now 40: MPX-03's machine-first-charting.spec.ts joined `sessions` because
    // the machine panel lives IN the settings-block form, the same surface
    // conditional-numbing-notes and repeat-client-fast-charting drive - and
    // those two are exactly the specs an earlier version of that panel broke,
    // so it must run in the lane that can break it.
    //
    // RECORDED AS A DECISION, with the cost MEASURED rather than estimated.
    // ONE test() at 390px only, with ten steps. Its runtime depends on the
    // SERVER's environment, which is unusual enough to state:
    //   * without HONE_SYNTHETIC_MACHINE_PROFILE=1 in webServer.env it runs
    //     steps 1-2 and the gate-closed branch - MEASURED 7.3s - and still
    //     asserts the claim that matters, that no real model is offered;
    //   * with the flag set it runs all ten - MEASURED 34.9s.
    // Both on an isolated local stack, re-measured 2026-10-16 on the tree
    // synced with production (the 2026-10-15 figures were 7.3s and 37.1s on
    // the pre-sync tree; a measurement names the tree it measured). THE ESTIMATES THIS
    // REPLACES WERE 15-20s AND 45-70s, so the one that matters for CI was
    // overstated by more than double - and CI only ever runs the CLOSED half,
    // because the flag is not in its webServer.env.
    //
    // Now 41: MPX-03's machine-create-mode-journey.spec.ts joined `sessions`
    // for the same reason as its sibling - it drives the settings-block form.
    // It is a SEPARATE file rather than more steps on the existing one because
    // it proves something that spec structurally cannot: what the machine
    // panel may and may not do BEFORE the settings block exists. The sibling
    // enters on a block that already exists, so the create-mode half of the
    // journey has never been mounted at all.
    //
    // RECORDED AS A DECISION, with the cost MEASURED. ONE test() at 390px
    // only, with eight steps, and its runtime depends on the SERVER's
    // environment exactly as the sibling's does:
    //   * gate closed, step 1 and the gate-closed branch - MEASURED 7.0s;
    //   * gate open, all eight steps - MEASURED 20.6s.
    // Re-measured 2026-10-16 on the synced tree; 9.5s and 24.6s pre-sync.
    // The estimate this replaces was 60-90s for the open half: nearly three
    // times the truth. Estimating browser cost upward feels prudent and is
    // not - it is how a lane acquires a budget nobody trusts.
    //
    // Now 42: MPX-03's machine-switch-discards-draft.spec.ts joined `sessions`
    // for the third time for the same reason - it drives the settings-block
    // form's machine panel - and filing it anywhere else would hide it from
    // the only lane its subject can regress in.
    //
    // A SEPARATE FILE, again for a structural reason rather than convenience:
    // it changes the machine and the mode UNDERNEATH a draft and asserts what
    // must NOT be in the record afterwards, so its row counts are deltas of
    // things that did not happen. The journey's counts are the arithmetic of
    // one walk down the happy path; merging the two would mean re-deriving
    // every count in the journey for cases unrelated to it, which is exactly
    // how that spec's counts went stale three times.
    //
    // COST, MEASURED on an isolated local stack on 2026-10-15. ONE test() at
    // 390px with seven steps:
    //   * gate closed - 6.0s;
    //   * gate open - 21.2s, with four navigations, one block save, three
    //     reading saves, one refused save and about fifteen queries, now
    //     including the clear-to-none limb added for Codex's P1.
    // Re-measured 2026-10-16 on the synced tree; 6.8s and 18.7s pre-sync.
    // The estimate said "should land near the journey's 22.3s", and it came in
    // under it.
    //
    // Now 43: MPX-03's machine-initial-save-retry.spec.ts, the fourth spec in
    // `sessions` from this lane and the one with the least substitutable job.
    // It drops the RESPONSE to the first Save - performing the request so the
    // server commits, then failing the page's fetch - reads the database to
    // prove the area is already there, and presses Save again. What that shows
    // is that the APPLICATION reuses its retry key, which no database test can
    // see: the DB proves the command absorbs a repeat carrying the same key,
    // and a form minting a fresh key per attempt would leave every one of
    // those tests passing with the hole wide open.
    //
    // COST, MEASURED on an isolated local stack on 2026-10-15. ONE test() at
    // 390px, four steps, two saves and about eight queries:
    //   * gate closed - 6.2s;
    //   * gate open - 9.7s, the lightest of the four, as predicted.
    // Re-measured 2026-10-16 on the synced tree; 8.2s and 13.0s pre-sync.
    //
    // THE FOUR MACHINE SPECS TOGETHER, which is the number this pin exists to
    // keep visible: 25.2s with the gate CLOSED and 86.4s with it open. CI runs
    // the closed half, so the lane pays about half a minute for all four -
    // against a ~6 min target and a 15 min ceiling. The estimates these
    // measurements replace added up to roughly two and a half minutes for two
    // of them alone.
    // Now 44 (production df33a762 had 40 with HON-48; the four machine specs above are on top): HON-48's team day view joined `calendar`, the group its
    // /calendar paths already select. RECORDED AS A DECISION per the note
    // above. Cost: SIX executed cases (six test() declarations, no loops): one
    // SQL-only row check, four desktop page loads (one also steps to the next
    // day) and one 390px touch page load, each a few seconds against the ~6 min
    // target and 15 min ceiling.
    // Now 46: the HON-48 day-layout matrix (calendar-day-layout.spec.ts and calendar-day-layout-single.spec.ts) joined `calendar`, the group
    // the /calendar paths already select. RECORDED AS A DECISION per the note above. Cost: ZERO executed cases in this lane: both files
    // self-skip unless CAL_LAYOUT_E2E=1 (the matrix is ~11 min of serial browser time, run locally at a PR's exact head), so a targeted
    // lane lists them and executes nothing.
    // Now 47: Insurance PEER-1308 D-4's dashboard-closed-row.spec.ts joined `sessions` with the other Today-roster specs.
    // RECORDED AS A DECISION per the note above. Cost: ONE case, a few seconds (one seeded client, one page load, one click).
    // Now 48: #1308's dashboard-phone-overflow.spec.ts joined `sessions` with the other Today-roster specs.
    // RECORDED AS A DECISION per the note above. Cost: FIVE executed cases (320 and 390 x owner and practitioner, plus one
    // five-tap navigation case), each a seeded studio, a magic-link login and a page load or a few.
    // Now 72 (was 71): dashboard-visit-card-actions.spec.ts (practitioner feedback, 26 Nov) joined `sessions` with the other Today-roster specs. RECORDED AS A DECISION per the note above. Cost: ONE case, a few seconds.
    // Now 51 after the merge of production: HON-8's machine-real-3g.spec.ts joined `sessions` beside machine-create-mode-journey (same surface; it proves the REAL
    // contracts, which the synthetic-id sibling cannot). CI cost: four journeys (flash and blend per model) at about 25 s each.
    // Before that, 49: the merge of production joined one more spec to this selection (production's own pin was 47 before #1308's two). The
    // number is the measured count of the merged tree, not a re-decision of any group; no executed-case cost of mine changes.
    // Production before this merge, 50: review-link-solo-owner.spec.ts (the review link hidden for a solo owner with nothing to review, #1336) joined `sessions`.
    // RECORDED AS A DECISION per the note above. Cost: ONE spec, a seeded solo studio and two page loads.
    // Now 51: dashboard-attention-dismissal.spec.ts (Needs attention: exact unpaid amounts, All outstanding, the gate-OFF default) joined
    // `sessions` with the other Dashboard specs. RECORDED AS A DECISION per the note above. Cost: SEVEN executed cases in an ordinary
    // run (gate OFF; the two dismissal cases skip), each a seeded studio, a magic-link login and a page load: about 45 seconds.
    // Now 52 after merging production into HON-8 (#1350): production's 51 (which counts dashboard-attention-dismissal.spec.ts) plus HON-8's
    // machine-real-3g.spec.ts, which is not in production. The number is the measured count of the merged tree; no group was re-decided.
    // Production, 53: HON-65's dashboard-last-treatment-closed.spec.ts (Last treatment visible on the CLOSED row, owner and practitioner at 1280 and
    // 390) joined `sessions` with the other Today-roster specs. RECORDED AS A DECISION per the note above. Cost: FOUR executed cases (two
    // roles x two widths), each a seeded studio, a magic-link login and one page load: about 90 seconds.
    // Now 54: #1424's calendar-own-first.spec.ts joined `calendar`. RECORDED AS A DECISION per the note above. It is OPT-IN
    // (CAL_OWN_FIRST_E2E=1) and self-skips in every CI lane, so the cost is listing one skipped file: no added run time. The 12-case
    // 1280/390 matrix (about 9 minutes with a cold build) is run on demand, not in the targeted lane.
    // After merging production (which took the count to 54 with calendar-own-first.spec.ts, above): HON-8 adds machine-one-selector.spec.ts (HON-8, one selector for xCell/Junior/Senior, save/reopen, leave guard) joined `sessions`
    // beside machine-switch-discards-draft.spec.ts. RECORDED AS A DECISION per the note above: it is the only lane its subject can regress in.
    // Now 56: machine-mode-then-save.spec.ts (HON-8: a mode click then a block save must not conflict with the user's own write; a genuine
    // second-tab edit still does) joined `sessions`. RECORDED AS A DECISION per the note above. Cost: FOUR executed cases (two models x two), each a
    // seeded studio, a magic-link login and a few page loads: about 2 minutes.
    // Now 64: HON-106's notifications-live-bell.spec.ts joined `calendar` (the shell's bell). RECORDED AS A DECISION per the note above. Cost: EIGHT
    // executed cases, each a seeded studio and a magic-link login: about 5 minutes in the targeted lane.
    // Now 62 after merging production (production alone: 56): HON-48's six five-user proof specs (hon48-five-user-booking, -moves-blocks, -denial, hon48-tablet-phone-selection,
    // hon48-returning-client-lookup, hon48-commit-visibility-timing) joined `calendar`. RECORDED AS A DECISION per the note above. Five of the six
    // are REQUIRED in the calendar lane and no longer self-skip (the self-skip was removed from those five). Only hon48-commit-visibility-timing
    // stays OPT-IN (HON48_TIMING_E2E=1, the timing rig) and self-skips in every CI lane, so it costs one listed skipped file and no added run time.
    // 63 with the charting New view spec joining `sessions`. It is OPT-IN (needs the rollout setting set to "all" on the app server) and self-skips in every
    // CI lane, so, like the HON-48 specs above, the cost is one listed skipped file and no added run time.
    // The five HON-48 five-user specs above are NO LONGER opt-in: they run in the required calendar lane (18 declarations, 23 cases after the device and size loops
    // in the tablet and phone spec; about 3 minutes measured on an owned stack). RECORDED AS A DECISION per the note above. The count is unchanged because the files were already listed; only the self-skip went.
    // hon48-commit-visibility-timing stays opt-in (HON48_TIMING_E2E=1), as do the two day-layout matrices and calendar-own-first.
    // Now 65 after merging production (production alone: 64): hon48-week-month-per-user.spec.ts joined `calendar` (HON-48: per-practitioner Week and Month, desktop and iPhone width). RECORDED AS A
    // DECISION per the note above. It is REQUIRED, not opt-in: it runs whenever the calendar group is selected. Its added run time is measured on an
    // owned stack and recorded in the pull request, not assumed here.
    // Three required dashboard journeys exercise checkout, rebooking and charting whenever the sessions group runs.
    expect(specsForGroups(["sessions"])).toContain("dashboard-rebook-chart.spec.ts");
    // Now 68 after merging production (production alone: 67; dashboard-rebook-chart.spec.ts, above, adds one). The last addition to production was: service-discard-while-saving.spec.ts joined `calendar` (Discard edits is disabled while a service save is in flight; desktop and emulated phone). RECORDED AS A
    // DECISION per the note above. It is REQUIRED, not opt-in: two cases, each a seeded studio and a login, about 2 minutes on an owned stack.
    // The receptionist calendar journey runs in the calendar group using the local desk flag.
    // Now 69 after merging production again (production alone: 68; dashboard-rebook-chart.spec.ts adds one). The last addition to production was: xcell-multiplex-visit.spec.ts, which joined `sessions` (the machine panel inside the settings-block form). RECORDED AS A DECISION per the
    // note above. It is REQUIRED, not opt-in. Cost, MEASURED on an owned stack: three cases in the chromium project (desktop, a 390px iPhone-sized
    // emulation, and Save pressed while the pick is pending), each a seeded studio, a magic-link login and one or two saves: about 15-20s each, a minute
    // in all. The iPhone WebKit case runs only in the non-required `webkit-iphone-visit` project and skips everywhere else.
    // Now 70 after merging production again (production alone: 69): multiplex-no-machine.spec.ts joined `sessions` (MultiPlex in a studio with ZERO registered machines). RECORDED AS A DECISION per the note
    // above. It is REQUIRED, not opt-in. Cost, to be MEASURED on an owned stack and recorded in the pull request: three cases in the chromium project
    // (desktop, a 390px iPhone-sized emulation, and the rollout-off toggle check), each a seeded studio and a login; the iPhone WebKit case runs only in the
    // non-required `webkit-iphone-visit` project and skips everywhere else.
    // Now 73 (production alone: 72): HON-131's calendar-find-time-window.spec.ts joined `calendar` (Find time's 7-day window: stated, checked beside the field, weeks two to
    // six searchable, selections kept, nothing booked). RECORDED AS A DECISION per the note above. It is REQUIRED, not opt-in: one case, a seeded studio, a member, a rebook
    // visit and a login, then eight read-only searches. Cost to be MEASURED on an owned stack and recorded in the pull request.
    // Now 74 (was 73): appointment-detail-feedback.spec.ts (HON-124 item 7: hover, pressed and keyboard focus on the appointment page's links, the exact "Start session" target, and the 44px floor under a coarse pointer) joined `calendar`, the group a change to app/(app)/calendar/** selects (it was first listed under `booking`, which that page's path does not select). RECORDED AS A DECISION per the note above. It is REQUIRED, not opt-in. Cost, MEASURED on an owned stack and recorded in the pull request: three cases in the chromium project (desktop, 390 px, and a touch-emulated height check), each a seeded studio, a login and one appointment page walk: about 2 minutes in all.
    // Now 75 (was 74): quick-book-feedback.spec.ts (HON-124 item 7: hover, pressed and keyboard focus on the Quick Book drawer's buttons, and the 44px floor under a coarse pointer) joined `calendar`, the group a change to app/(app)/calendar/** selects. RECORDED AS A DECISION per the note above. It is REQUIRED, not opt-in. Cost, MEASURED on an owned stack and recorded in the pull request: three cases in the chromium project (desktop, 390 px, and a touch-emulated height check), each a seeded studio, a login and one drawer walk: about 2 minutes in all.
    // Now 78 (was 77): multiplex-copied-area-ipad.spec.ts (HON-8: a copied or otherwise saved legacy area is switched to MultiPlex by an explicit step, on an emulated iPad) joined `sessions` beside it. RECORDED AS A DECISION per the note above; non-required `webkit-ipad-multiplex` project, skips everywhere else.
    // Now 77 (was 76): multiplex-new-area-ipad.spec.ts (HON-8: MultiPlex on a brand-new area versus a saved area) joined `sessions`, the group a change to the settings-block form selects. RECORDED AS A DECISION per the note above. It runs only in the non-required `webkit-ipad-multiplex` project and skips everywhere else, so it adds no required CI time.
    // Now 79 (was 78): receptionist-repeat-signin.spec.ts (a receptionist-only repeat sign-in lands on the desk, never the paid-signup page) joined `calendar` beside the other desk specs. RECORDED AS A DECISION per the note above. REQUIRED, not opt-in. Cost: one case in the chromium project, one seeded studio, one magic-link sign-in and one landing check: about 1 minute.
    // Now 80 (was 79): machine-switches-senior-ipad.spec.ts (HON-81: the owner's machine switches, Senior 3G enabled, made the default, charted, reopened and switched off) joined `sessions` beside the other iPad specs. RECORDED AS A DECISION per the note above. It runs only in the non-required `webkit-ipad-multiplex` project and skips everywhere else.
    // Now 81 (was 80): multi-studio-stale-tab.spec.ts (HON-185: a tab opened for studio A is blocked, and its save refused, after another tab switches to studio B) joined `sessions` beside multi-studio-session-start.spec.ts. RECORDED AS A DECISION per the note above. It is REQUIRED, not opt-in. Cost: one case in the chromium project, one seeded studio pair, one login, two tabs and two saves: about 1 minute.
    // Now 82 (was 81): probe-reselect-v11.spec.ts (HON-305: Reselect this probe in Charting V11 adds a new probe entry from the same eligible lot and explains an ineligible one, at 1440, 810 and 390) joined `sessions` beside the other probe specs. RECORDED AS A DECISION per the note above. It is REQUIRED. Cost: three cases in the chromium project, one seeded studio each, two saves each: about 2 minutes.
    // Now 85 (was 84): personal-sounds.spec.ts (HON-106: sounds stay off until chosen, one sound for two open tabs, one shared mute, mute stops playback) joined `calendar` beside the live bell. RECORDED AS A DECISION per the note above. It is REQUIRED. Cost: two cases in the chromium project, one seeded studio each: about 2 minutes.
    // 83 (was 82): sterile-lot-used-up.spec.ts (HON-307: a probe lot marked used up in Records leaves In stock and Reselect, with the reason, and Undo restores it, at 1440, 810 and 390) joined `sessions` beside the other probe specs. RECORDED AS A DECISION per the note above. It is REQUIRED. Cost: three cases in the chromium project, one seeded studio each: about 2 minutes.
    // Now 89 (was 88): walk-in-link-and-visit-aftercare.spec.ts (a walk-in chart is linked once and checked out, and aftercare for one visit changes that visit only, at 1440, 820 and 390) joined `sessions`. RECORDED AS A DECISION per the note above. REQUIRED. Cost: about 4 minutes.
    // Now 88 (was 86): default-machine-unit.spec.ts (HON-8: an area saved with the default machine switches to MultiPlex and back, after a reload and from a copied visit) and start-visit-warnings.spec.ts (allergies and last-visit cautions stand first where a visit starts) joined `sessions` beside the other charting specs. RECORDED AS A DECISION per the note above. They are REQUIRED. Cost: about 6 minutes together.
    // Now 86 (was 85): unsaved-block-draft-restore.spec.ts (HON-263: unsaved settings-block text is offered after a reload, restored without saving, and never reaches the next practitioner on the same tab) joined `sessions` beside the other charting specs. RECORDED AS A DECISION per the note above. It is REQUIRED.
    // Now 76 (was 75): calendar-feed-feedback.spec.ts (HON-124 item 7: hover, pressed and keyboard focus on the Settings > Profile calendar-feed card, never making or showing a feed link, and the 44px floor under a coarse pointer) joined `calendar`, the group a change to app/(app)/settings/profile/CalendarFeedCard.tsx selects. RECORDED AS A DECISION per the note above. It is REQUIRED, not opt-in. Cost, MEASURED on an owned stack and recorded in the pull request: five short cases in the chromium project (desktop, 390 px, a studio with no feed, and two touch-emulated height checks), each a seeded studio, a login and one profile page: about 2 minutes in all.
    const selected = specsForGroups(["calendar", "sessions", "smoke"]);
    expect(selected).toContain("mobile-ux.spec.ts");
    expect(selected).toHaveLength(90);
  });

  it("attributable app code still narrows, so the fail-safe did not swallow targeting", () => {
    // The two-way self-test. Without this, 'always extended' would also pass
    // the fail-safe tests and the whole targeting system would be dead.
    const s = selectBrowserGroups(["app/(app)/clients/[id]/sessions/[sessionId]/actions.ts"]);
    expect(s.extended).toBe(false);
    expect([...s.groups].sort()).toEqual(["sessions", "smoke"]);
  });

  it("docs-only still needs no browser at all", () => {
    const s = selectBrowserGroups(["docs/13_BACKLOG_AND_DECISIONS.md"]);
    expect(s.extended).toBe(false);
    expect(s.groups).toEqual([]);
  });

  it("targeted coverage is as few saturated shards as its specs need, and extended EXTENDED_SHARDS, both at BROWSER_WORKERS workers", () => {
    // WAS "targeted is still ONE shard". Both lanes are sharded now: the
    // targeted lane was running 36 specs in a single job at ~95% of its 15 min
    // ceiling and being cancelled on the slower half of the runner spread.
    //
    // SELECTION is what this describe block asserts is unchanged, and it still
    // is — the groups and specs above are untouched. Only the number of jobs
    // they are spread over moved.
    const targeted = plan("app/(app)/clients/[id]/sessions/[sessionId]/actions.ts").browser;
    const extended = plan("e2e/helpers/seed.ts").browser;

    expect(targeted.shards).toBe(browserShardTotal({ extended: false, specCount: targeted.specs.length }));
    expect(targeted.shards).toBe(Math.max(1, Math.ceil(targeted.specs.length / TARGETED_SPECS_PER_SHARD)));
    expect(extended.sharded).toBe(true);
    // 4 -> 3 (saturate then shard): each runner now runs BROWSER_WORKERS workers.
    expect(extended.shards).toBe(EXTENDED_SHARDS);
    expect(EXTENDED_SHARDS).toBe(3);
    expect(targeted.workers).toBe(BROWSER_WORKERS);
    expect(extended.workers).toBe(BROWSER_WORKERS);
  });

  it("a full-matrix diff with NO browser groups is planned as the EXTENDED lane", () => {
    // `vitest.config.ts` yields no groups, so `browser_specs` is empty and the
    // shard command runs the WHOLE suite. The workflow treats that as extended
    // coverage — EXTENDED_SHARDS shards, 35 min — and this planner has to agree, or it tells
    // a contributor the targeted lane runs when CI runs the other one.
    const p = plan("vitest.config.ts");
    expect(p.full_matrix_required).toBe(true);
    expect(p.browser.groups).toEqual([]);
    expect(p.browser.shards).toBe(EXTENDED_SHARDS);
  });
});

describe("acceptance case 1 — docs-only", () => {
  const p = plan("docs/production/migration-ledger.md", "README.md");
  it("runs no DB, browser, mobile, payment or Google lane", () => {
    expect(laneRuns(p, "db integration")).toBe(false);
    expect(laneRuns(p, "browser e2e")).toBe(false);
    expect(laneRuns(p, "payment browser")).toBe(false);
    expect(laneRuns(p, "google browser")).toBe(false);
    expect(laneRuns(p, "mobile completion")).toBe(false);
    expect(laneRuns(p, "typecheck")).toBe(false);
  });
});

describe("acceptance case 2 — migration-only", () => {
  const p = plan("supabase/migrations/0166_x.sql", "tests/migrations/0166-x.test.ts");
  it("runs validation + DB/security only", () => {
    expect(laneRuns(p, "typecheck")).toBe(true);
    expect(laneRuns(p, "db integration")).toBe(true);
    expect(laneRuns(p, "browser e2e")).toBe(false);
    expect(laneRuns(p, "payment browser")).toBe(false);
    expect(laneRuns(p, "google browser")).toBe(false);
    expect(laneRuns(p, "mobile completion")).toBe(false);
  });
});

describe("acceptance case 3 — session UI only", () => {
  const p = plan("app/(app)/clients/[id]/sessions/[sessionId]/actions.ts");
  it("selects the sessions group (plus smoke) and no unrelated lane", () => {
    const s = sel("app/(app)/clients/[id]/sessions/[sessionId]/actions.ts");
    expect(s.groups).toContain("sessions");
    expect(s.groups).toContain("smoke");
    expect(s.extended).toBe(false);
    expect(laneRuns(p, "payment browser")).toBe(false);
    expect(laneRuns(p, "google browser")).toBe(false);
    expect(laneRuns(p, "mobile completion")).toBe(false);
  });
  it("runs materially fewer specs than the whole suite", () => {
    const specs = specsForGroups(sel("app/(app)/clients/[id]/sessions/x.ts").groups) as string[];
    const total = readdirSync("e2e").filter((f) => f.endsWith(".spec.ts")).length;
    expect(specs.length).toBeLessThan(total);
    expect(specs.length).toBeGreaterThan(0);
  });
});

describe("acceptance case 4 — intake UI only", () => {
  it("selects the intake group", () => {
    const s = sel("app/(app)/clients/[id]/intake/actions.ts");
    expect(s.groups).toContain("intake");
    expect(s.extended).toBe(false);
    expect(specsForGroups(s.groups)).toContain("intake-review-integrity.spec.ts");
  });
});

describe("acceptance case 5 — payment only", () => {
  const p = plan("app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts");
  it("runs the payment lane", () => {
    expect(laneRuns(p, "payment browser")).toBe(true);
  });
  it("does not run Google or mobile", () => {
    expect(laneRuns(p, "google browser")).toBe(false);
    expect(laneRuns(p, "mobile completion")).toBe(false);
  });
});

describe("acceptance case 6 — Google only", () => {
  const p = plan("lib/google-calendar/sync/reconcile.ts");
  it("runs the Google lane and not payment/mobile", () => {
    expect(laneRuns(p, "google browser")).toBe(true);
    expect(laneRuns(p, "payment browser")).toBe(false);
    expect(laneRuns(p, "mobile completion")).toBe(false);
  });
});

describe("acceptance case 7 — shared browser fixture", () => {
  it("forces EXTENDED coverage (sharded), never a narrow group", () => {
    for (const f of ["e2e/helpers/seed.ts", "playwright.config.ts", "lib/supabase/server.ts", "middleware.ts"]) {
      const s = sel(f);
      expect(s.extended, `${f} must force extended coverage`).toBe(true);
      expect(s.groups).toEqual([EXTENDED]);
      expect(s.reason).toMatch(/shared/i);
    }
  });
  it("extended coverage means every spec, and is sharded into four", () => {
    const p = plan("e2e/helpers/seed.ts");
    expect(p.browser.extended).toBe(true);
    expect(p.browser.sharded).toBe(true);
    expect(specsForGroups([EXTENDED])).toBeNull(); // null = run everything
  });

  it("docs-only and migration-only still select NO browser job", () => {
    expect(sel("docs/production/migration-ledger.md").groups).toEqual([]);
    expect(sel("supabase/migrations/0166_x.sql").groups).toEqual([]);
    expect(plan("supabase/migrations/0166_x.sql").browser.groups).toEqual([]);
  });
});

describe("acceptance case 8 — workflow / CI change", () => {
  it("requires the full matrix", () => {
    const p = plan(".github/workflows/ci.yml");
    expect(p.full_matrix_required).toBe(true);
    expect(laneRuns(p, "payment browser")).toBe(true);
    expect(laneRuns(p, "google browser")).toBe(true);
    expect(laneRuns(p, "mobile completion")).toBe(true);
  });
});

describe("acceptance case 9 — unknown shared path fails safe", () => {
  it("unattributable application code falls back to extended coverage", () => {
    const s = sel("app/some-brand-new-surface/page.tsx");
    expect(s.extended).toBe(true);
    expect(s.reason).toMatch(/failing safe/i);
  });
  it("an empty diff falls back to extended coverage", () => {
    const s = sel();
    expect(s.extended).toBe(true);
    expect(s.reason).toMatch(/failing safe/i);
  });
});

describe("acceptance case 10 — nightly concurrency (the PR group is proved in ci-config.test.ts)", () => {
  it("nightly concurrency stays separate from PR concurrency", async () => {
    const { readFileSync } = await import("node:fs");
    const nightly = readFileSync(".github/workflows/nightly.yml", "utf8");
    expect(nightly).toMatch(/group: nightly-/);
    expect(nightly).not.toMatch(/hone-pr-ci-/);
  });
});

describe("ci:plan output contract", () => {
  it("explains every lane decision", () => {
    const p = plan("app/(app)/clients/[id]/sessions/x.ts");
    for (const l of p.lanes as Array<{ lane: string; why: string }>) {
      expect(l.why.length, `${l.lane} must state a reason`).toBeGreaterThan(5);
    }
  });
  it("reports the selected groups and whether the full matrix is required", () => {
    const p = plan("package.json");
    expect(p.full_matrix_required).toBe(true);
    expect(p.browser.groups.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// HON-73: a vitest file's FILENAME must not pick browser groups. #1563 changed
// fifteen unit-test files and a receipt, and PATH_TO_GROUP matched words in
// their names ("admin", "calendar", "appointment", "google-calendar"), so it
// ran 111 of 188 browser specs on four targeted shards, plus the WebKit and
// storage-photos lanes, for no code a browser executes.
// ---------------------------------------------------------------------------

describe("HON-73: unit-test filenames select no browser group", () => {
  const PR_1563 = [
    "docs/production/pending-releases/1563.json",
    "tests/app/admin/admin-console.test.ts",
    "tests/app/admin/admin-studio-detail.test.ts",
    "tests/app/calendar/appointment-card-refresh.test.ts",
    "tests/app/dashboard/no-metrics-across-client-boundary.test.ts",
    "tests/app/dashboard/onboarding-flag-off-contract.test.ts",
    "tests/app/settings/availability-flag-off-contract.test.ts",
    "tests/app/settings/consent/is-live-controls.test.ts",
    "tests/app/settings/google-calendar-callback-boundary.test.ts",
    "tests/app/settings/import/quick-import-action.test.ts",
    "tests/app/settings/legal-name-switch-hidden.test.ts",
    "tests/app/settings/payment-status-copy.test.ts",
    "tests/app/settings/postcare-automation.test.ts",
    "tests/app/settings/practitioner-identity-callers.test.ts",
    "tests/app/settings/profile/calendar-feed-rotation.test.ts",
    "tests/app/settings/tracking-ui-providers.test.ts",
  ];

  it("#1563's exact diff runs no browser shard, so neither the WebKit nor the storage-photos lane", () => {
    const p = plan(...PR_1563);
    expect(p.browser.groups).toEqual([]);
    expect(laneRuns(p, "browser e2e")).toBe(false);
    // The WebKit and storage-photos jobs key off browser_specs; an empty selection names none of their specs.
    expect(p.browser.specs ?? []).toEqual([]);
    // The classifier's own lanes are untouched: a payment- or Google-named unit test still selects its fake-provider lane.
    expect(laneRuns(p, "payment browser")).toBe(true);
    expect(laneRuns(p, "google browser")).toBe(true);
  });

  it("a unit test beside real app code adds none of ITS filename's groups", () => {
    const app = "app/(app)/clients/[id]/sessions/[sessionId]/actions.ts";
    expect(sel(app, "tests/app/admin/admin-console.test.ts").groups).toEqual(sel(app).groups);
    expect(sel(app, "tests/app/admin/admin-console.test.ts").groups).not.toContain("owner_admin");
  });

  it("a changed e2e spec still selects its own group", () => {
    expect(sel("e2e/move-appointment-custom-time.spec.ts").groups).toContain("booking");
  });

  it("app code that matches a rule by name still selects it (the rule is narrowed for test files only)", () => {
    expect(sel("app/(app)/settings/google-calendar/page.tsx").groups).toContain("google");
    expect(sel("app/(app)/calendar/move-appointment-actions.ts").groups).toEqual(expect.arrayContaining(["booking", "calendar"]));
  });

  it("a non-test helper under tests/ keeps its old selection", () => {
    expect(sel("tests/app/helpers/appointment-fixture.ts").groups).toContain("booking");
  });

  it("no browser suite or Playwright config imports a vitest file, directly or through a tests/ helper", async () => {
    const { readFileSync, readdirSync, existsSync, statSync } = await import("node:fs");
    const path = await import("node:path");
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((n) => {
        const p = path.join(d, n);
        return statSync(p).isDirectory() ? (n === "node_modules" ? [] : walk(p)) : /\.(ts|tsx|mjs|js)$/.test(n) ? [p] : [];
      });
    const roots = readdirSync(".").filter((n) => /^e2e(-[\w]+)?$/.test(n) && statSync(n).isDirectory());
    expect(roots, "the browser suites this guard scans").toEqual(expect.arrayContaining(["e2e", "e2e-payment", "e2e-google", "e2e-mobile"]));
    const queue = [...roots.flatMap(walk), ...readdirSync(".").filter((n) => /^playwright.*\.config\.ts$/.test(n))];
    const seen = new Set<string>();
    const reached: string[] = [];
    const resolve = (from: string, spec: string) => {
      const base = spec.startsWith("@/") ? spec.slice(2) : path.join(path.dirname(from), spec);
      for (const ext of ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts"]) if (existsSync(base + ext) && statSync(base + ext).isFile()) return path.normalize(base + ext);
      return null;
    };
    while (queue.length) {
      const f = queue.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      for (const m of readFileSync(f, "utf8").matchAll(/(?:\bfrom|\bimport\(?|\brequire\()\s*["']((?:\.{1,2}\/|@\/)[^"']+)["']/g)) {
        const r = resolve(f, m[1]);
        if (!r) continue;
        if (r.startsWith("tests/") || r.startsWith("tests" + path.sep)) reached.push(r);
        // Follow only into tests/: app code is attributed by its own rules, and vitest files can only be reached through test helpers.
        if (r.startsWith("tests") || roots.some((root) => r.startsWith(root))) queue.push(r);
      }
    }
    // The control: the payment suite really does reach tests/ (its DB fixture), so the scan is not vacuous.
    expect(reached.some((f) => f.startsWith(path.join("tests", "db", "helpers")))).toBe(true);
    expect(reached.filter((f) => /\.test\.tsx?$/.test(f))).toEqual([]);
  });
});

describe("regression coverage when only production code changes", () => {
  it("keeps extended coverage for an otherwise unmapped feature", () => {
    expect(plan("app/features/unmapped/page.tsx").browser.extended).toBe(true);
  });

  it.each([
    ["app/features/charting-records/page.tsx", "marketing-pages.spec.ts"],
    ["app/features/booking-calendar/page.tsx", "marketing-pages.spec.ts"],
    ["app/reschedule/[token]/RescheduleForm.tsx", "portal-cards-reschedule-notifications.spec.ts"],
    ["app/(app)/clients/[id]/ProfilePortalLinkButton.tsx", "client-profile-tabs.spec.ts"],
    ["app/(app)/clients/[id]/sessions/[sessionId]/DoneChartingButton.tsx", "mobile-ux.spec.ts"],
    ["app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx", "mobile-ux.spec.ts"],
  ])("%s runs %s even alongside another targeted change", (file, spec) => {
    const { browser } = plan(file, "app/(app)/calendar/CalendarToolbar.tsx");
    expect(browser.extended || browser.specs.includes(spec)).toBe(true);
  });

  it.each([
    "app/(app)/calendar/[id]/page.tsx",
    "app/(app)/calendar/AppointmentLifecycleActions.tsx",
    "components/checkout-button.tsx",
    "components/completed-visit-checkout.tsx",
    "components/use-dialog-keyboard.ts",
  ])("exercises appointment completion and checkout for %s", (file) => {
    const p = plan(file);
    expect(laneRuns(p, "mobile completion")).toBe(true);
    expect(laneRuns(p, "payment browser")).toBe(true);
    expect(p.full_matrix_required).toBe(false);
  });
});
