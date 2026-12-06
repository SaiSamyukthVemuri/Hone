import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8");
const code = (p: string) =>
  read(p)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const PICKER_PATH = "app/(app)/clients/[id]/sessions/new/ModalityPicker.tsx";
const PAGE_PATH = "app/(app)/clients/[id]/sessions/new/page.tsx";
const PICKER = code(PICKER_PATH);
const PAGE = code(PAGE_PATH);

describe("SESSION-START-01: the client leaf, and only the leaf", () => {
  it("the picker is a client component", () => {
    expect(read(PICKER_PATH).trimStart().startsWith('"use client"')).toBe(true);
  });

  it("does NOT drag the clinical page into the client", () => {
    expect(PAGE).not.toContain('"use client"');
    expect(PAGE).not.toContain("useFormStatus");
  });

  it("the spinner primitive stays server-compatible and is not forked", () => {
    expect(code("components/ui/spinner.tsx")).not.toContain('"use client"');
    expect(PICKER).toContain('from "@/components/ui/spinner"');
    expect(PICKER).not.toMatch(/animate-spin/);
  });
});

describe("SESSION-START-01: ONE form is the mechanism, not a detail", () => {
  it("renders exactly one form", () => {
    expect(PICKER.match(/<form\b/g) ?? []).toHaveLength(1);
  });

  it("the modality rides the submit button, so the server contract is unchanged", () => {
    expect(PICKER).toMatch(/name="modality"/);
    expect(PICKER).toMatch(/value=\{modality\}/);
    expect(PICKER).not.toMatch(/type="hidden"[\s\S]{0,60}name="modality"/);
  });

  it("the shared hidden fields are spelled once, not per card", () => {
    expect(PICKER.match(/name="client_id"/g) ?? []).toHaveLength(1);
    expect(PICKER.match(/name="appointment_id"/g) ?? []).toHaveLength(1);
  });
});

describe("SESSION-START-01: what the practitioner sees on press", () => {
  it("BOTH cards disable while the action is in flight", () => {
    expect(PICKER).toMatch(/disabled=\{pending\}/);
    expect(PICKER).not.toMatch(/disabled=\{isChosen\}/);
  });

  it("only the pressed card announces itself busy", () => {
    expect(PICKER).toMatch(/aria-busy=\{isChosen \|\| undefined\}/);
    expect(PICKER).not.toMatch(/aria-busy=\{pending/);
  });

  it("the spinner is silent, because aria-busy is already the voice", () => {
    expect(PICKER).toMatch(/<Spinner size="sm" \/>/);
    expect(PICKER).not.toMatch(/<Spinner[^>]*label=/);
  });

  it("which card is pending comes from the submitted data, not from memory", () => {
    expect(PICKER).toMatch(/const \{ pending, data \} = useFormStatus\(\)/);
    expect(PICKER).toMatch(/data\?\.get\("modality"\)/);
    expect(PICKER).not.toContain("useState");
  });

  it("hydration is signalled from the CLIENT snapshot, and the server says false", () => {
    expect(PICKER).toMatch(/useSyncExternalStore\(\s*subscribeToNothing,\s*\(\) => true,\s*\(\) => false,\s*\)/);
    expect(PICKER).toMatch(/data-hydrated=\{hydrated \? "true" : undefined\}/);
    expect(PICKER).not.toMatch(/<button[\s\S]{0,400}?data-hydrated/);
  });
});

describe("SESSION-START-01: geometry is stable on press", () => {
  it("the spinner slot is reserved whether or not it holds a spinner", () => {
    expect(PICKER).toMatch(/inline-flex size-4 shrink-0/);
    expect(PICKER).toMatch(/\{isChosen \? <Spinner size="sm" \/> : null\}/);
  });

  it("the description stays IN FLOW while pending — the card cannot shrink", () => {
    expect(PICKER).toMatch(/className=\{isChosen \? "opacity-0" : undefined\}>\{description\}/);
    expect(PICKER).not.toMatch(/isChosen \? "Starting session…" : description/);
  });

  it("the hidden half is the OVERLAY, never the description", () => {
    expect(PICKER).toMatch(/aria-hidden="true" className="absolute inset-0/);
    expect(PICKER).toMatch(
      /<span className=\{isChosen \? "opacity-0" : undefined\}>\{description\}<\/span>/,
    );
  });

  it("NEGATIVE CONTROL: the slot is not itself conditional", () => {
    const slot = PICKER.slice(PICKER.indexOf("ml-auto inline-flex size-4"));
    expect(slot.slice(0, 200)).not.toMatch(/isChosen &&/);
  });
});

describe("SESSION-START-01: the old defect cannot come back", () => {
  it("no raw submit button survives on this route's picker", () => {
    const submits = PICKER.match(/type="submit"/g) ?? [];
    expect(submits).toHaveLength(1);
    expect(PICKER).toContain("useFormStatus");
  });

  it("the page no longer builds its own card or imports the action directly", () => {
    expect(PAGE).not.toContain("ModalityCard");
    expect(PAGE).not.toContain("startSessionAction");
    expect(PAGE).toContain("<ModalityPicker");
  });

  it("the card is reachable by keyboard and shows it", () => {
    expect(PICKER).toContain("FOCUS_RING");
    expect(PICKER).toContain("CONTROL_DISABLED");
  });
});
