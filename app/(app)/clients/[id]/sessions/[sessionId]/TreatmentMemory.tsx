import { formatAreaLabel, resolveBlockAreas } from "@/lib/sessions/block-areas";
import type { PointOfCareBlock } from "@/lib/sessions/point-of-care-memory";
import { apilusModalityLabel } from "@/lib/constants";
import { profileById } from "@/lib/machines/catalogue";
import { machineModelLabel } from "@/lib/machines/display-name";

function machineName(profileId: string | null | undefined) {
  const p = profileId ? profileById(profileId) : undefined;
  return p ? machineModelLabel(p) : null;
}
import styles from "./workspace.module.css";

function areas(b: PointOfCareBlock) {
  return resolveBlockAreas(b.structured_areas, b);
}

export function areaLabel(b: PointOfCareBlock) {
  return areas(b).map(formatAreaLabel).join(", ") || b.block_name || "Area not recorded";
}

function key(b: PointOfCareBlock) {
  return JSON.stringify(areas(b).map(a => [a.area, a.laterality]).sort());
}

const MODE_LABELS: Record<string, string> = { thermo: "Thermolysis", thermolysis: "Thermolysis", blend: "Blend", galv: "Galvanic", galvanic: "Galvanic" };

function values(b: PointOfCareBlock | undefined, machines: Readonly<Record<string, string | null>>) {
  return [
    b ? machineName(machines[b.id]) : null,
    b?.machine_frequency,
    b?.mode ? (MODE_LABELS[b.mode] ?? b.mode) : null,
    b?.apilus_modality ? apilusModalityLabel(b.apilus_modality) : null,
    b?.energy_level,
    b?.probe_label || b?.probe_size,
    b?.tolerance_rating != null ? `${b.tolerance_rating}/5` : null,
    b?.minutes_performed,
  ];
}

export function TreatmentMemory({ previous, current, aftercare, machines = {}, bookedMinutes = null }: {
  previous: PointOfCareBlock[];
  current: PointOfCareBlock[];
  aftercare: boolean;
  machines?: Readonly<Record<string, string | null>>;
  bookedMinutes?: number | null;
}) {
  const checks = [
    ["Areas recorded", current.length > 0 && current.every(b => areas(b).length > 0), "#chart-treatment"],
    ["Probe lot", current.length > 0 && current.every(b => b.probe_lot_confirmed && b.probe_lot_number), "#chart-treatment"],
    ["Client tolerance", current.length > 0 && current.every(b => b.tolerance_rating != null), "#chart-treatment"],
    ["Aftercare", aftercare, "#finish-appointment"],
  ] as const;
  const minutes = current.reduce((n, b) => n + (Number(b.minutes_performed) || 0), 0);
  const summary = [`${minutes} min recorded`, bookedMinutes != null ? `${bookedMinutes} booked` : null].filter(Boolean).join(" · ");
  return (
    <>
      <section className={styles.checklist}>
        <h2>Visit checklist</h2>
        <p>Saved entries only</p>
        {checks.map(([label, done, href]) => (
          <a key={label} href={href} data-check={label} data-done={done ? "true" : "false"} className={styles.checkRow}>
            <b aria-hidden="true">{done ? "✓" : ""}</b>
            <span>{label}<span className="sr-only">{done ? ", recorded" : ", needs review"}</span></span>
            {done ? null : <i>Review</i>}
          </a>
        ))}
        <small className={styles.checkSummary}>{summary}</small>
      </section>
      {previous.length > 0 && (
        <section id="treatment-memory" className={styles.memory}>
          <h2>Treatment memory</h2>
          {previous.map(block => {
            const matches = areas(block).length ? current.filter(b => key(b) === key(block)) : [];
            const last = values(block, machines);
            const saved = values(matches.length === 1 ? matches[0] : undefined, machines);
            return (
              <div key={block.id}>
                <h3>{areaLabel(block)}</h3>
                {matches.length > 1 && <p>Multiple matching blocks. Review each in the chart.</p>}
                <table>
                  <thead><tr><th>Setting</th><th>Last</th><th>Today</th></tr></thead>
                  <tbody>
                    {["Machine", "Frequency", "Mode", "Modality", "EL", "Probe", "Tolerance", "Minutes"].map((label, i) => (
                      last[i] != null || saved[i] != null ?
                        <tr key={label}><th scope="row">{label}</th><td>{last[i] ?? "None"}</td><td>{saved[i] ?? "None"}</td></tr> : null
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}
