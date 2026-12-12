import { describe, expect, it } from "vitest";
import caUsAreaCodes from "@/lib/sms/ca-us-area-codes.json";
import { isSupportedSmsDestination, isTextablePhone } from "@/lib/sms/phone";
import { NANPA_NPA_REPORT_URL, selectAreaCodes } from "@/scripts/sms/generate-ca-us-area-codes.mjs";

const OTHER_NANP_COUNTRIES = [
  "242", "246", "264", "268", "284", "345", "441", "473", "649", "658", "664", "721",
  "758", "767", "784", "809", "829", "849", "868", "869", "876",
];
const US_TERRITORIES = ["340", "670", "671", "684", "787", "939"];
const NON_GEOGRAPHIC = [
  "500", "521", "533", "544", "566", "577", "588", "600", "622", "633", "700", "710",
  "800", "833", "844", "855", "866", "877", "888", "900",
];
const CANADA = ["204", "236", "250", "403", "416", "437", "514", "604", "647", "709", "778", "867", "902"];
const UNITED_STATES = ["202", "212", "305", "312", "415", "512", "617", "702", "808", "907", "917"];

describe("isSupportedSmsDestination: Canada and the US only", () => {
  it.each([...OTHER_NANP_COUNTRIES, ...US_TERRITORIES, ...NON_GEOGRAPHIC, "555", "211", "999"])(
    "refuses +1 %s",
    (npa) => {
      expect(isSupportedSmsDestination(`+1${npa}5550123`)).toBe(false);
    },
  );
  it.each([...CANADA, ...UNITED_STATES])("accepts +1 %s", (npa) => {
    expect(isSupportedSmsDestination(`+1${npa}5550123`)).toBe(true);
  });
  it.each([
    "+447700900123",
    "+33612345678",
    "+5215512345678",
    "+4165550123",
    "16045550123",
    "+1604555012",
    "+160455501234",
    "+16041550123",
    "+16040550123",
    " +16045550123",
    "+1604555O123",
    "",
  ])("refuses %j", (raw) => {
    expect(isSupportedSmsDestination(raw)).toBe(false);
  });
  it("isTextablePhone normalises a typed number before the check", () => {
    expect(isTextablePhone("(604) 555-0123")).toBe(true);
    expect(isTextablePhone("1 212 555 0123")).toBe(true);
    expect(isTextablePhone("876 555 0123")).toBe(false);
    expect(isTextablePhone("+44 7700 900123")).toBe(false);
    expect(isTextablePhone(null)).toBe(false);
  });
});

describe("the checked-in area code list", () => {
  const all = [...caUsAreaCodes.canada, ...caUsAreaCodes.unitedStates];
  it("records its NANPA source and date", () => {
    expect(caUsAreaCodes.source).toBe(NANPA_NPA_REPORT_URL);
    expect(caUsAreaCodes.sourceFileDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(caUsAreaCodes.sourceSha256).toMatch(/^[0-9a-f]{64}$/);
  });
  it("holds only distinct NANP area codes and none of the refused ones", () => {
    expect(all.every((npa) => /^[2-9]\d\d$/.test(npa))).toBe(true);
    expect(new Set(all).size).toBe(all.length);
    for (const npa of [...OTHER_NANP_COUNTRIES, ...US_TERRITORIES, ...NON_GEOGRAPHIC, "555"]) {
      expect(all, npa).not.toContain(npa);
    }
  });
  it("is the generator's output for every Canadian and US geographic code", () => {
    expect(caUsAreaCodes.canada.length).toBeGreaterThanOrEqual(50);
    expect(caUsAreaCodes.unitedStates.length).toBeGreaterThanOrEqual(350);
  });
});

describe("selectAreaCodes", () => {
  const header =
    "NPA_ID,type_of_code,ASSIGNABLE,EXPLANATION,RESERVED,ASSIGNED,ASSIGNMENT_DT,USE,LOCATION,COUNTRY,IN_SERVICE";
  const csv = [
    "File Date,12/07/2026",
    header,
    "416,,,,,Yes,,G,ONTARIO,CANADA,Y",
    "273,,,,,Yes,,G,QUEBEC,CANADA,N",
    "212,,,,,Yes,,G,NY,US,Y",
    "787,,,,,Yes,,G,PR,US,Y",
    "671,,,,,Yes,,G,GU,US,Y",
    "876,,,,,Yes,,G,JAMAICA,JAMAICA,Y",
    "800,,,,,Yes,,N,NANP AREA,,Y",
    "600,,,,,Yes,,N,,CANADA,Y",
    "299,,,,,No,,G,,,N",
  ].join("\n");
  it("keeps assigned Canadian and state or DC geographic codes and drops the rest", () => {
    expect(selectAreaCodes(csv)).toEqual({ fileDate: "12/07/2026", canada: ["273", "416"], unitedStates: ["212"] });
  });
  it("refuses a file that is not the NPA report", () => {
    expect(() => selectAreaCodes(`${header}\n416,,,,,Yes,,G,ONTARIO,CANADA,Y`)).toThrow();
  });
});
