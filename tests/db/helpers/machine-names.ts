// A studio machine's display name is unique per studio (index studio_machines_studio_display_name_uniq on lower(btrim(display_name)); the column allows 1 to 80 characters).
// Three DB files named machines `Room ` plus 4 to 6 random hex characters. With 4 hex characters (65,536 values) and four machines registered per studio per
// arrange, a pair collides with probability of about 6/65536 per arrange, so a few CI runs in a hundred failed on "duplicate key ... studio_machines_studio_display_name_uniq"
// in setup (CI runs 46265489194 and 46300502461). A per-process counter makes two names from one process never equal; the random part keeps two processes apart.
let counter = 0;
export function uniqueMachineName(prefix = "Room"): string {
  counter += 1;
  return `${prefix} ${counter}-${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}
