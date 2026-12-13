const areaLabels = new Map([
  ["upper_lip", "Upper lip"],
  ["lower_legs", "Lower legs"],
  ["full_face", "Full face"],
]);

export function displayArea(area: string): string {
  return area.replace(/\b(?:upper_lip|lower_legs|full_face)\b/gi, key => areaLabels.get(key.toLowerCase()) ?? key);
}
