import { listMessageIds } from "./mail";
import { E2E_MAILPIT_URL } from "./local-env";

export type SignInMail = { id: string; code: string; link: string; subject: string };

/** The next sign-in email for the address: the eight digits a person reads in it, and its link, empty when it has none. */
export async function waitForSignInMail(email: string, excludeIds: string[], timeoutMs = 30_000): Promise<SignInMail> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const id = (await listMessageIds(email)).find((candidate) => !excludeIds.includes(candidate));
    if (id) {
      const mail = (await fetch(`${E2E_MAILPIT_URL}/api/v1/message/${id}`).then((r) => r.json())) as { HTML: string; Subject: string };
      const link = /href="([^"]+\/verify[^"]*)"/.exec(mail.HTML)?.[1].replaceAll("&amp;", "&") ?? "";
      const words = mail.HTML.replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/https?:\/\/\S+/g, " ");
      const code = /(?<!\d)\d{8}(?!\d)/.exec(words)?.[0];
      if (!code) throw new Error("the sign-in email has no eight-digit code");
      return { id, code, link, subject: mail.Subject };
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("no sign-in email arrived");
}
