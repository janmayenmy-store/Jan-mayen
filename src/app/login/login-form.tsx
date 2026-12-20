"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { api, ApiError } from "@/lib/client-api";

export function LoginForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<"password" | "code">("password");
  const [recovery, setRecovery] = useState(false);

  async function onPassword(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ twoFactor?: boolean }>("/api/auth/login", { body: { email: fd.get("email"), password: fd.get("password") } });
      if (res.twoFactor) {
        setStep("code");
        setBusy(false);
        return;
      }
      router.replace("/");
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  async function onCode(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ recoveryCodesLeft: number | null }>("/api/auth/two-factor", { body: { code: String(fd.get("code") ?? "") } });
      // After a recovery code, show the security page so the user sees how many codes are left.
      router.replace(res.recoveryCodesLeft === null ? "/" : `/account/two-factor?recovery=${res.recoveryCodesLeft}`);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
      const restart = err instanceof ApiError && (err.details as { restart?: boolean } | undefined)?.restart;
      if (restart) {
        setStep("password");
        setRecovery(false);
      }
    }
  }

  if (step === "code") {
    return (
      <form onSubmit={onCode} className="mt-8 space-y-4" key={recovery ? "recovery" : "totp"}>
        <p className="text-[13px] text-graphite">
          {recovery ? "Enter one of the recovery codes you saved when you set up two-factor sign-in. Each code works once." : "Open your authenticator app and enter the 6-digit code for JAN MAYEN ERP."}
        </p>
        <Field label={recovery ? "Recovery code" : "Authentication code"}>
          {recovery ? (
            <Input name="code" autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="XXXXX-XXXXX" required autoFocus />
          ) : (
            <Input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} placeholder="123456" required autoFocus />
          )}
        </Field>
        {error && <p className="text-[12.5px] text-negative" role="alert">{error}</p>}
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          {busy ? "Checking…" : "Verify"}
        </Button>
        <div className="flex justify-between text-[12.5px] font-semibold">
          <button type="button" className="text-mist hover:text-ink" onClick={() => { setRecovery(!recovery); setError(null); }}>
            {recovery ? "Use the authenticator app" : "Use a recovery code"}
          </button>
          <button type="button" className="text-mist hover:text-ink" onClick={() => { setStep("password"); setRecovery(false); setError(null); }}>
            Start again
          </button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={onPassword} className="mt-8 space-y-4">
      <Field label="Email">
        <Input name="email" type="email" autoComplete="username" required autoFocus />
      </Field>
      <Field label="Password">
        <Input name="password" type="password" autoComplete="current-password" required />
      </Field>
      {error && <p className="text-[12.5px] text-negative" role="alert">{error}</p>}
      <Button type="submit" variant="primary" className="w-full" disabled={busy}>
        {busy ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
