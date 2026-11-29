import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { AuthLayout, FormError } from "@/components/auth/AuthLayout";
import { TextField } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { useLogin } from "@/hooks/useSession";
import { safeNext } from "@/lib/navigation";

// Only the email is remembered on this device. The password is never stored by
// ATLAS; the browser's own password manager can offer to save it.
const REMEMBER_KEY = "atlas.rememberedEmail";

function readRememberedEmail(): string {
  try {
    return localStorage.getItem(REMEMBER_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeRememberedEmail(email: string | null) {
  try {
    if (email) localStorage.setItem(REMEMBER_KEY, email);
    else localStorage.removeItem(REMEMBER_KEY);
  } catch {
    /* storage unavailable: the preference simply isn't remembered */
  }
}

export function LoginPage() {
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const navigate = useNavigate();
  const login = useLogin();
  const remembered = readRememberedEmail();
  const [email, setEmail] = useState(params.get("email") ?? remembered);
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(Boolean(remembered));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate(
      { email, password, rememberMe },
      {
        onSuccess: () => {
          writeRememberedEmail(rememberMe ? email.trim().toLowerCase() : null);
          navigate(next, { replace: true });
        },
      },
    );
  };

  return (
    <AuthLayout
      eyebrow="Welcome back"
      title="Sign in to ATLAS"
      description="Pick up where you left off across your organizations and workspaces."
      footer={
        <>
          New to ATLAS?{" "}
          <Link
            to={`/register${params.toString() ? `?${params}` : ""}`}
            className="font-medium text-graphite-900 underline decoration-persimmon-500 decoration-2 underline-offset-4 hover:text-persimmon-600"
          >
            Create an account
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-5" noValidate>
        <FormError message={login.error?.message ?? null} />
        <TextField
          label="Work email"
          type="email"
          name="username"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@company.com"
          required
        />
        <TextField
          label="Password"
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
        <label className="flex cursor-pointer items-start gap-2.5 text-sm text-graphite-700">
          <input
            type="checkbox"
            checked={rememberMe}
            onChange={(e) => setRememberMe(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-persimmon-500"
          />
          <span>
            Keep me signed in for 30 days
            <span className="block text-xs text-graphite-500">Remembers your email on this device. Don't use on a shared computer.</span>
          </span>
        </label>
        <Button
          type="submit"
          size="lg"
          className="w-full"
          loading={login.isPending}
          disabled={!email || !password}
        >
          Sign in <ArrowRight className="h-4 w-4" />
        </Button>
      </form>
    </AuthLayout>
  );
}
