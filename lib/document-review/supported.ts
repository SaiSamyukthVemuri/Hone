const supported: Readonly<Record<string, readonly string[]>> = {
  "dectro-apilus:senior-3g": ["flash", "microflash", "multiplex", "electrolysis"],
  "dectro-apilus:junior-3g": ["flash", "thermolysis"],
};

export type SelectedMachine = { profileId: string; version: number; modeKey: string };

export function supportsDisplay(profileId: string, version: number, modeKey: string) {
  return version === 3 && Object.hasOwn(supported, profileId) && supported[profileId].includes(modeKey);
}
