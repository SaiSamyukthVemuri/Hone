import { describe, expect, it } from "vitest";
import { honeHasAPart, onlyHoneCanCorrect, summarizeRejections, TOLL_FREE_REJECTIONS, TWILIO_HELP_URL, twilioGuidanceUrl } from "@/lib/sms/toll-free-rejections";

// The toll-free verification codes on https://www.twilio.com/docs/api/errors, read on 22 December 2026.
const DOCUMENTED = `
30437 30440 30441 30442 30443 30444 30445 30446 30447 30448 30449 30451
30452 30455 30456 30457 30458 30459 30460 30461 30462 30463 30464 30465
30466 30467 30468 30469 30470 30471 30472 30473 30474 30475 30476 30477
30478 30479 30480 30481 30482 30483 30484 30486 30487 30488 30489 30490
30491 30492 30493 30494 30495 30496 30497 30498 30499 30501 30502 30503
30504 30505 30506 30507 30508 30509 30510 30511 30512 30513 30515 30516
30517 30518 30519 30520 30521 30522 30523 30524 30525 30526 30527 30528
30529 30530 30531 30532 30533 30534 30535 30536 30537 30538 30539 30540
30541 30542 30543 30544 30545 30546 30547 30548 30549 30550 30551 30552
30553 30554 30555 30556 30557 30558 30559 30560 30561 30562 30563 30564
30565 30566 30567 30568 30569 30570 30915
`.trim().split(/\s+/).map(Number);
// Twilio's codes for a text that was not delivered; they are never the reason a request was refused.
const ABOUT_DELIVERY = [30032, 30436, 30450, 30453, 30454, 30485, 30500];

const sentences = (text: string) => text.match(/[^.?!]+[.?!]+(?=\s|$)/g)!.map((s) => s.trim());
const everyCode = Object.keys(TOLL_FREE_REJECTIONS).map(Number);

describe("Twilio's reasons for refusing a toll-free number, in Hone's words", () => {
  it("explains every documented code and no other", () => {
    expect([...everyCode].sort((a, b) => a - b)).toEqual([...DOCUMENTED].sort((a, b) => a - b));
    for (const code of ABOUT_DELIVERY) expect(TOLL_FREE_REJECTIONS[code], String(code)).toBeUndefined();
  });
  it.each(everyCode)("%i has what went wrong, what to do and an address at Twilio, in full sentences without a long dash", (code) => {
    const { wrong, fix, who } = TOLL_FREE_REJECTIONS[code]!;
    for (const text of [wrong, fix]) {
      expect(text).toMatch(/^[A-Z].{10,}\.$/);
      expect(text).not.toMatch(/–|—|contact hone/i);
    }
    expect(["owner", "hone"]).toContain(who);
    expect(twilioGuidanceUrl(code)).toBe(`https://www.twilio.com/docs/api/errors/${code}`);
  });
  it("30498 reads exactly as the owner wrote it", () => {
    expect(summarizeRejections([30498], true).reasons).toEqual([
      {
        codes: [30498],
        text:
          "The way you described collecting client consent doesn't match the example you provided. " +
          "Please update your information to reflect how your studio collects permission to send text messages.",
      },
    ]);
  });
  it("Twilio's help page is linked over https", () => {
    expect(TWILIO_HELP_URL).toBe("https://help.twilio.com/");
  });
});

describe("several codes become one list", () => {
  it("codes with the same correction share one entry, and no sentence is ever said twice, even with every code at once", () => {
    const { reasons } = summarizeRejections([30545, 30547, 30545, 30498], true);
    expect(reasons.map((r) => r.codes)).toEqual([[30545, 30547], [30498]]);
    for (const correctable of [true, false]) {
      const all = summarizeRejections(everyCode, correctable).reasons.flatMap((r) => sentences(r.text));
      expect(all.filter((s, i) => all.indexOf(s) !== i)).toEqual([]);
    }
  });
  it("a request that cannot be corrected says what went wrong and asks the owner for nothing", () => {
    expect(summarizeRejections([30498], false).reasons).toEqual([
      { codes: [30498], text: "The way you described collecting client consent doesn't match the example you provided." },
    ]);
  });
});

describe("a reason Hone does not know is never invented", () => {
  it.each([[[30999]], [[30485]], [[]]])("%j: no reason, no link, and Hone has to look", (codes) => {
    expect(summarizeRejections(codes, true)).toEqual({ reasons: [], guidance: [], codes, unexplained: true, honePages: false });
  });
  it("an unknown code beside a known one keeps the known reason, shows both codes and links only the known page", () => {
    expect(summarizeRejections([30498, 30999], true)).toMatchObject({ reasons: [{ codes: [30498] }], guidance: [30498], codes: [30498, 30999], unexplained: true });
  });
});

describe("who has to act", () => {
  it("only when every code is for Hone is the owner left out", () => {
    expect(onlyHoneCanCorrect([30447])).toBe(true);
    expect(onlyHoneCanCorrect([30524, 30478])).toBe(true);
    expect(onlyHoneCanCorrect([30447, 30498])).toBe(false);
    expect(onlyHoneCanCorrect([30999])).toBe(false);
    expect(onlyHoneCanCorrect([])).toBe(false);
  });
  it("a code Twilio never takes again closes the request, also beside codes the owner could correct", () => {
    expect(onlyHoneCanCorrect([30498, 30524])).toBe(true);
  });
  it("one code for Hone is enough for Hone to have a part in it", () => {
    expect(honeHasAPart([30446, 30478])).toBe(true);
    expect(honeHasAPart([30446, 30999])).toBe(false);
  });
  it("codes about the booking page or automatic replies, which Hone writes, are marked", () => {
    expect(summarizeRejections([30513], true).honePages).toBe(true);
    expect(summarizeRejections([30498], true).honePages).toBe(false);
  });
});
