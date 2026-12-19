"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui";
import { api } from "@/lib/client-api";

/**
 * A button that calls an ERP API and refreshes the page. Every server action is permission-checked
 * and audited server-side; this component only handles confirmation, pending state and errors.
 */
export function ActionButton({
  url,
  method = "POST",
  body,
  children,
  confirm,
  prompt,
  promptField = "reason",
  variant = "secondary",
  size = "md",
  redirectTo,
  onDone,
  className,
}: {
  url: string;
  method?: "POST" | "PATCH" | "DELETE" | "PUT";
  body?: Record<string, unknown>;
  children: ReactNode;
  confirm?: string;
  prompt?: string;
  promptField?: string;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  redirectTo?: string;
  onDone?: (result: unknown) => void;
  className?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function run() {
    if (confirm && !window.confirm(confirm)) return;
    let payload = body ?? {};
    if (prompt) {
      const value = window.prompt(prompt);
      if (value === null) return;
      payload = { ...payload, [promptField]: value };
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api<{ message?: string; redirect?: string }>(url, { method, body: payload });
      if (res && typeof res === "object" && res.message) setMessage(res.message);
      onDone?.(res);
      const target = (res && typeof res === "object" && res.redirect) || redirectTo;
      if (target) router.push(target);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button type="button" variant={variant} size={size} onClick={run} disabled={busy} className={className}>
        {busy ? "Working…" : children}
      </Button>
      {error && (
        <span role="alert" className="max-w-xs text-[11.5px] text-negative">
          {error}
        </span>
      )}
      {message && <span className="max-w-xs text-[11.5px] text-positive">{message}</span>}
    </span>
  );
}
