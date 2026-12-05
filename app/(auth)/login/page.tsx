import { isGoogleSignInEnabled, isLoginCodeEntryEnabled } from "@/lib/auth/sign-in-options";
import LoginForm from "./LoginForm";

// The sign-in options are read on the server (lib/auth/sign-in-options.ts). Unset, the page is the production page: Google shown, no code entry.
export default function LoginPage() {
  return <LoginForm googleEnabled={isGoogleSignInEnabled()} codeEntryEnabled={isLoginCodeEntryEnabled()} />;
}
