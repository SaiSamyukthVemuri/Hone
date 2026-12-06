import { E2E_MAILPIT_URL } from "./local-env";

type MailpitMessage = { ID: string; To: Array<{ Address: string }> };

async function searchMessages(email: string): Promise<MailpitMessage[]> {
  const list = await fetch(
    `${E2E_MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`,
  ).then((r) => r.json() as Promise<{ messages: MailpitMessage[] }>);
  return list.messages ?? [];
}

export async function listMessageIds(email: string): Promise<string[]> {
  return (await searchMessages(email)).map((m) => m.ID);
}

export async function waitForMagicLink(
  email: string,
  appOrigin: string,
  options: { excludeIds?: string[]; timeoutMs?: number } = {},
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const exclude = new Set(options.excludeIds ?? []);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const message = (await searchMessages(email)).find(
      (m) => !exclude.has(m.ID),
    );
    if (message) {
      const full = await fetch(
        `${E2E_MAILPIT_URL}/api/v1/message/${message.ID}`,
      ).then((r) => r.json() as Promise<{ Text: string; HTML: string }>);
      const body = `${full.Text ?? ""}\n${full.HTML ?? ""}`;
      const match = body.match(/https?:\/\/[^\s"'<>\])]+verify[^\s"'<>\])]*/);
      if (match) {
        return match[0].replaceAll("&amp;", "&");
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    `no magic link for ${email} arrived in Mailpit within ${timeoutMs}ms (is the local stack running with supabase start?). App origin: ${appOrigin}`,
  );
}
