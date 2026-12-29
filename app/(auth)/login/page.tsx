import { isGoogleSignInEnabled, isLoginCodeEntryEnabled } from "@/lib/auth/sign-in-options";
import { botCheckSiteKey } from "@/lib/auth/bot-check";
import LoginForm from "./LoginForm";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { error } = await searchParams;
  return (
    <LoginForm
      googleEnabled={isGoogleSignInEnabled()}
      codeEntryEnabled={isLoginCodeEntryEnabled()}
      signInRefused={error === "auth"}
      botCheckKey={botCheckSiteKey(process.env)}
    />
  );
}
