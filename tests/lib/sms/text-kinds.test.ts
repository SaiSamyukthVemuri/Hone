import { describe, expect, it } from "vitest";
import { parseTextChoice, suggestedTexts, TEXT_CHOICE_SHOWN, textChoiceFrom, textsNowOn } from "@/lib/sms/text-kinds";

const choice = (a: boolean, b: boolean, c: boolean) => ({ send_confirmation_sms: a, send_24h_sms_reminders: b, send_2h_sms_reminders: c });

describe("the texts an owner chooses during set-up", () => {
  it("suggests confirmations and the 24-hour reminder, not the 2-hour one", () => {
    expect(suggestedTexts()).toEqual(choice(true, true, false));
  });
  it("reads a form only when it showed the choice, and an empty tick as no", () => {
    const form = new FormData();
    form.set("send_24h_sms_reminders", "yes");
    expect(textChoiceFrom(form)).toBeNull();
    form.set(TEXT_CHOICE_SHOWN, "yes");
    expect(textChoiceFrom(form)).toEqual(choice(false, true, false));
  });
  it("does not guess from an answer that is not complete", () => {
    for (const bad of [null, "x", {}, { send_confirmation_sms: true }]) expect(parseTextChoice(bad)).toBeNull();
  });
  it.each([
    [choice(true, true, false), /^Now on: booking confirmations and 24-hour reminders\. Clients who agreed/],
    [choice(true, true, true), /^Now on: booking confirmations, 24-hour reminders and 2-hour reminders\./],
    [choice(false, true, false), /^Now on: 24-hour reminders\./],
    [choice(false, false, false), /^Choose which texts your clients get\.$/],
    [null, /^Choose which texts your clients get\.$/],
  ])("tells the owner which texts are on now: %j", (on, words) => {
    expect(textsNowOn(on)).toMatch(words);
  });
});
