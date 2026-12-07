import { isGoogleSignInEnabled, isLoginCodeEntryEnabled } from "@/lib/auth/sign-in-options";
import LoginForm from "./LoginForm";

export default function LoginPage() {
  return <LoginForm googleEnabled={isGoogleSignInEnabled()} codeEntryEnabled={isLoginCodeEntryEnabled()} />;
}
