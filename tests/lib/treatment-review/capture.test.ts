import { describe, expect, it } from "vitest";
import { confirmScreen, demoScreen, inspectScreen } from "../../../lib/treatment-review/capture";

describe("machine screen review", () => {
  it("keeps native precision and requires review of the exact transcription", () => {
    expect(inspectScreen(demoScreen).fields.map(f => f.value)).toEqual(["0.04", "32", "2"]);
    expect(confirmScreen(demoScreen, null)).toBeNull();
    expect(confirmScreen(demoScreen.replace("32", "31"), demoScreen)).toBeNull();
    expect(confirmScreen(demoScreen, demoScreen)?.previewOnly).toBe(true);
  });
  it.each([
    ["Senior","Junior"], ["Thermo Flash","MicroFlash"], ["0.04","0.004"],
    ["32%","132%"], ["32%","32"], ["0.04","0,04"], ["0.04","O.04"],
    ["Pulse 2","Pulse 2\nPulse 3"], ["Pulse 2",""], ["Pulse 2","Pulse 0"],
    ["Pulse 2","Pulse 2\nUnknown"],
  ])("blocks ambiguous or unsupported %s → %s", (from, to) => {
    const text = demoScreen.replace(from, to);
    expect(confirmScreen(text, text)).toBeNull();
  });
});
