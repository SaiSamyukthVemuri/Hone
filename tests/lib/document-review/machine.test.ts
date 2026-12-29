import { describe, expect, it } from "vitest";
import { readMachine } from "@/lib/document-review/machine";

const flash = "Senior 3G\nThermo Flash\nH.F. time 0.04 s\nH.F. intensity 32%\nPulse 2";
const micro = "Senior 3G\nMicroFlash\nH.F. time 0.040 s\nH.F. intensity 32%\nPulse 2";
const multiplex = "Senior 3G\nMultiPlex\nH.F. warming intensity 11%\nH.F. time 0.043 s\nPulse 2\nH.F. warming time 1.8 s\nH.F. intensity 76%";
const electrolysis = "Senior 3G\nElectrolysis\nGlv time 10 s\nGlv mA 0.45 mA";
const values = (text: string) => Object.fromEntries(readMachine(text).fields.map(f => [f.key, f.value]));

describe("Machine screen transcription", () => {
  it("returns labelled evidence for each reading and identifies this as unverified", () => {
    const review = readMachine(flash);
    expect(review.fields.map(f => f.source)).toEqual(flash.split("\n"));
    expect(review.fields.map(f => f.label)).toEqual(["Machine", "Mode", "H.F. time (s)", "H.F. intensity (%)", "Pulse"]);
    expect(review.warnings.join(" ")).toMatch(/check every digit/i);
    expect(values(flash)).toEqual({
      model: "Senior 3G", mode: "Thermo Flash", hf_pulse_time: "0.04", hf_intensity: "32", pulse_count: "2",
    });
  });

  it.each(["Flash Thermo", "Thermolysis"])("recognizes only the Junior 3G %s label", mode => {
    const text = `Dectro Apilus Junior 3G\r\n${mode}\r\n\r\nHF time: 0.12s\r\nPulse 2\r\nHF intensity: 100 %`;
    expect(values(text)).toEqual({
      model: "Junior 3G", mode, hf_pulse_time: "0.12", hf_intensity: "100", pulse_count: "2",
    });
    expect(readMachine(text.replace("Junior", "Senior")).fields).toEqual([]);
  });

  it("withholds results for a different selected model, version or mode", () => {
    const chosen = { profileId: "dectro-apilus:senior-3g", version: 3, modeKey: "flash" };
    expect(readMachine(flash, chosen).fields).toHaveLength(5);
    for (const mismatch of [{ profileId: "dectro-apilus:junior-3g" }, { version: 1 }, { modeKey: "microflash" }]) {
      const result = readMachine(flash, { ...chosen, ...mismatch });
      expect(result.fields).toEqual([]);
      expect(result.warnings.join(" ")).toMatch(/does not match/);
    }
  });

  it("retains trailing zeroes and does not round or convert units", () => {
    expect(values(micro).hf_pulse_time).toBe("0.040");
    expect(values(electrolysis)).toEqual({
      model: "Senior 3G", mode: "Electrolysis", galvanic_time: "10", galvanic_current: "0.45",
    });
    expect(values(electrolysis.replace("0.45 mA", "0.45"))).toEqual(values(electrolysis));
  });

  it("separates the two stages by their labels, even with interleaved lines", () => {
    expect(values(multiplex)).toEqual({
      model: "Senior 3G", mode: "MultiPlex", warming_time: "1.8", warming_intensity: "11",
      hf_pulse_time: "0.043", hf_intensity: "76", pulse_count: "2",
    });
  });

  it.each([
    "", "Senior 3G", flash.repeat(60), flash.replace("Senior", "Junior"),
    flash.replace("3G", "3G Pro"), flash.replace("Thermo Flash", "Blend"),
    multiplex.replace("Senior 3G", "xCell Pur"), multiplex.replace("warming time", "time"),
    flash.replace("0.04", "0.0O"), flash.replace("0.04", "-0.04"), flash.replace("0.04", "0,04"),
    flash.replace("0.04", "0.00"), flash.replace("0.04", "0.040"), micro.replace("0.040", "0.04"),
    flash.replace("0.04 s", "40 ms"), flash.replace("0.04 s", "0.04"), flash.replace("32%", "32"),
    flash.replace("32%", "101%"), flash.replace("32%", "0%"), flash.replace("32%", "32.0%"),
    flash.replace("Pulse 2", "Pulse 2 s"), flash.replace("Pulse 2", "Pulse 2.0"),
    flash.replace("Pulse 2", "Pulse 0"), flash.replace("Pulse 2", "Pulse 12345"),
    flash.replace("Pulse 2", "Pulse 2 3"), flash.replace("Pulse 2", "H.F. intensity 32%"),
    flash.replace("Pulse 2", ""), flash + "\nPulse 2", flash + "\nUnknown 3",
    electrolysis.replace("0.45 mA", "450 µA"), electrolysis.replace("0.45 mA", "0.45 MA"),
    electrolysis.replace("Glv mA", "Glv MA"),
    electrolysis.replace("0.45 mA", "0.45 %"), electrolysis.replace("Glv mA", "Glv"),
  ])("withholds all readings when uncertain (case %#)", text => {
    const review = readMachine(text);
    expect(review.fields).toEqual([]);
    expect(review.warnings.length).toBeGreaterThan(0);
  });
});
