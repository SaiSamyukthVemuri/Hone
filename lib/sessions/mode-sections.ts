export type ModeSections = {
  showModality: boolean;
  showThermo: boolean;
  showGalv: boolean;
};

export function resolveModeSections(mode: string | null | undefined): ModeSections {
  const m = (mode ?? "").trim();
  return {
    showModality: m === "thermo" || m === "blend",
    showThermo: m === "thermo" || m === "blend",
    showGalv: m === "galv" || m === "blend",
  };
}
