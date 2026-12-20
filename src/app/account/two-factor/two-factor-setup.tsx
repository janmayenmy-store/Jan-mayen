"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { api } from "@/lib/client-api";

type Started = { secret: string; uri: string; qrSvg: string };

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const download = () => {
    const text = `JAN MAYEN ERP recovery codes\nCreated ${new Date().toLocaleString("en-MY")}\nEach code works once.\n\n${codes.join("\n")}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "jan-mayen-erp-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="mt-6 space-y-4">
      <div>
        <h2 className="text-[15px] font-semibold">Save your recovery codes</h2>
        <p className="mt-1 text-[12.5px] text-graphite">
          If you lose your phone, each of these codes lets you sign in once instead of an app code. Keep them somewhere safe and private. They are shown only now.
        </p>
      </div>
      <ul className="grid grid-cols-2 gap-2 rounded-[18px] bg-fog p-4 font-mono text-[13.5px] tracking-wider" aria-label="Recovery codes">
        {codes.map((c) => (
          <li key={c} className="select-all">
            {c}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={download}>
          Download as text file
        </Button>
        <Button type="button" onClick={() => navigator.clipboard?.writeText(codes.join("\n"))}>
          Copy
        </Button>
      </div>
      <label className="flex items-center gap-2 text-[12.5px]">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I have saved these codes
      </label>
      <Button type="button" variant="primary" className="w-full" disabled={!saved} onClick={onDone}>
        Continue
      </Button>
    </div>
  );
}

export function TwoFactorSetup({ enabled, required }: { enabled: boolean; required: boolean }) {
  const router = useRouter();
  const [started, setStarted] = useState<Started | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<"none" | "regenerate" | "disable">("none");

  async function call<T>(body: Record<string, unknown>): Promise<T | null> {
    setBusy(true);
    setError(null);
    try {
      return await api<T>("/api/account/two-factor", { body });
    } catch (err) {
      setError((err as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  if (codes) {
    return (
      <RecoveryCodes
        codes={codes}
        onDone={() => {
          setCodes(null);
          router.replace("/");
          router.refresh();
        }}
      />
    );
  }

  if (!enabled) {
    if (!started) {
      return (
        <div className="mt-6 space-y-4">
          <ol className="list-decimal space-y-1.5 pl-5 text-[12.5px] text-graphite">
            <li>Install an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or 1Password.</li>
            <li>Show the QR code here and scan it with the app.</li>
            <li>Enter the 6-digit code the app shows, then save your recovery codes.</li>
          </ol>
          {error && <p className="text-[12.5px] text-negative" role="alert">{error}</p>}
          <Button type="button" variant="primary" className="w-full" disabled={busy} onClick={async () => setStarted(await call<Started>({ action: "start" }))}>
            {busy ? "Preparing…" : "Show QR code"}
          </Button>
        </div>
      );
    }
    return (
      <form
        className="mt-6 space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const code = String(new FormData(e.currentTarget).get("code") ?? "");
          const res = await call<{ recoveryCodes: string[] }>({ action: "confirm", code });
          if (res) {
            setCodes(res.recoveryCodes);
            router.refresh();
          }
        }}
      >
        <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
          {/* The SVG is generated on the server from this user's own otpauth URI. */}
          <img src={`data:image/svg+xml;utf8,${encodeURIComponent(started.qrSvg)}`} alt="QR code for your authenticator app" width={176} height={176} className="rounded-[14px] bg-white p-2" />
          <div className="min-w-0 text-[12.5px] text-graphite">
            <p>Scan this with your authenticator app. If you cannot scan it, add an account by hand with this key (time-based):</p>
            <p className="mt-2 break-all font-mono text-[13px] tracking-wider text-ink select-all" aria-label="Setup key">
              {started.secret.match(/.{1,4}/g)?.join(" ")}
            </p>
            <p className="mt-2 text-mist">The QR code works for 15 minutes.</p>
          </div>
        </div>
        <Field label="Code from the app">
          <Input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} placeholder="123456" required autoFocus />
        </Field>
        {error && <p className="text-[12.5px] text-negative" role="alert">{error}</p>}
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>
          {busy ? "Checking…" : "Turn on two-factor sign-in"}
        </Button>
      </form>
    );
  }

  return (
    <div className="mt-6 space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant={panel === "regenerate" ? "primary" : "secondary"} onClick={() => { setPanel(panel === "regenerate" ? "none" : "regenerate"); setError(null); }}>
          New recovery codes
        </Button>
        <Button type="button" variant={panel === "disable" ? "primary" : "secondary"} onClick={() => { setPanel(panel === "disable" ? "none" : "disable"); setError(null); }}>
          {required ? "Move to a new phone" : "Turn off"}
        </Button>
      </div>
      {panel !== "none" && (
        <form
          className="space-y-3 rounded-[18px] bg-fog p-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const body = { action: panel, password: fd.get("password"), code: fd.get("code") };
            if (panel === "regenerate") {
              const res = await call<{ recoveryCodes: string[] }>(body);
              if (res) setCodes(res.recoveryCodes);
            } else {
              const res = await call(body);
              if (res) {
                setPanel("none");
                router.refresh();
              }
            }
          }}
        >
          <p className="text-[12.5px] text-graphite">
            {panel === "regenerate"
              ? "Your current recovery codes stop working and ten new ones are shown once."
              : required
                ? "This removes the current authenticator. Your role requires two-factor sign-in, so you set it up again on the new phone straight away."
                : "Your account will be protected by the password alone."}
          </p>
          <Field label="Password">
            <Input name="password" type="password" autoComplete="current-password" required />
          </Field>
          <Field label="Code from the app, or a recovery code">
            <Input name="code" autoComplete="one-time-code" required />
          </Field>
          {error && <p className="text-[12.5px] text-negative" role="alert">{error}</p>}
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "Checking…" : panel === "regenerate" ? "Create new codes" : required ? "Remove and set up again" : "Turn off two-factor sign-in"}
          </Button>
        </form>
      )}
    </div>
  );
}
