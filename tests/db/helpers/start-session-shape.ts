export type StartSessionShape = "0181" | "0241";

export function normalizeSql(sql: string): string {
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const LOOKUP_RE =
  /select s\.id, s\.appointment_id into v_session_id, v_existing_appt from public\.sessions s where (.*?) limit 1 for update;/g;

export function classifyStartSessionSource(prosrc: string): StartSessionShape {
  const code = normalizeSql(prosrc);
  if (code.length === 0) throw new Error("start_session source is empty");
  const lookups = [...code.matchAll(LOOKUP_RE)];
  if (lookups.length !== 1) {
    throw new Error(`expected exactly one coalesce lookup statement, found ${lookups.length}`);
  }
  const where = lookups[0][1];
  for (const common of [
    "s.studio_id = v_studio_id",
    "s.client_id = p_client_id",
    "s.practitioner_id = v_practitioner",
    "s.modality = p_modality",
    "s.deleted_at is null",
    "s.started_at >= (now() - make_interval(mins => coalesce(p_coalesce_minutes, 90)))",
  ]) {
    if (!where.includes(common)) throw new Error(`coalesce lookup lacks the common condition: ${common}`);
  }
  const identity = where.includes("s.appointment_id = p_appointment_id");
  const nullEligible = where.includes("s.appointment_id is null");
  if (identity !== nullEligible) {
    throw new Error("coalesce lookup carries half of the appointment-identity predicate");
  }
  if (identity) {
    if (!where.includes("p_appointment_id is null or s.appointment_id = p_appointment_id or s.appointment_id is null")) {
      throw new Error("coalesce lookup identity predicate is not the 0241 shape");
    }
    return "0241";
  }
  if (!where.endsWith("order by s.started_at desc")) {
    throw new Error("coalesce lookup is not the 0181 shape");
  }
  return "0181";
}

export function resolveStartSessionShape(args: {
  prosrc: string;
  migrationsRecorded: readonly string[];
}): StartSessionShape {
  const fromSource = classifyStartSessionSource(args.prosrc);
  const recorded = args.migrationsRecorded.includes("0241");
  const fromHistory: StartSessionShape = recorded ? "0241" : "0181";
  if (fromSource !== fromHistory) {
    throw new Error(
      `start_session source reads as ${fromSource} but migration 0241 is ${recorded ? "recorded" : "not recorded"}`,
    );
  }
  return fromSource;
}
