export function cardDraft(values: Record<string, string>) {
  const keys = Object.keys(values);
  if (!(values.client_name || (values.first_name && values.last_name))) return null;
  if (keys.some(key => !/^[a-z_]+$/.test(key) || /[\t\r\n]/.test(values[key]))) return null;
  const cells = keys.map(key => '"' + values[key].replaceAll('"', '""') + '"');
  return keys.join("\t") + "\n" + cells.join("\t");
}
