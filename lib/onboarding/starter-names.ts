// Constraint: without a name in the account, a purchase names the studio after the email address.
export function chosenName(name: string | null, email: string | null): string {
  const mail = (email ?? "").split("@")[0].trim();
  const made = [mail, mail.slice(0, 89) + "'s studio", mail.slice(0, 85) + "'s new studio"];
  return !name || (mail && made.includes(name)) ? "" : name;
}
