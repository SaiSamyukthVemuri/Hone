export function readBlockSaveGuard(form: string): string {
  if (!/onClick=\{submit\}\s*disabled=\{saveBlocked\}\s*data-testid="save-treatment-area"/.test(form)) {
    throw new Error("The settings block Save button must use the shared saveBlocked guard.");
  }
  const guard = /^\s*const saveBlocked\s*=\s*([\s\S]+?);/m.exec(form)?.[1];
  if (!guard) throw new Error("The settings block saveBlocked condition must be present.");
  return guard;
}
