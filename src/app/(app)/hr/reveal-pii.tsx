"use client";

import { Eye } from "lucide-react";
import { useState } from "react";
import { Button, DefinitionList } from "@/components/ui";
import { api } from "@/lib/client-api";

type Pii = Record<string, string>;

const LABELS: [string, string][] = [
  ["identityNo", "IC / passport"],
  ["taxNo", "Income tax no."],
  ["epfNo", "EPF no."],
  ["socsoNo", "SOCSO no."],
  ["bankName", "Bank"],
  ["bankAccountNo", "Account no."],
  ["bankAccountName", "Account holder"],
  ["personalEmail", "Personal email"],
  ["emergencyContact", "Emergency contact"],
  ["address", "Address"],
];

/** Sensitive identifiers stay hidden until asked for; the request is audited server-side. */
export function RevealPii({ employeeId, last4 }: { employeeId: string; last4: string | null }) {
  const [pii, setPii] = useState<Pii | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (pii) return <DefinitionList items={LABELS.map(([k, l]) => ({ label: l, value: pii[k] || "—" }))} />;
  return (
    <div className="space-y-3">
      <p className="text-[13px] text-graphite">
        IC / passport ending <span className="num font-semibold text-ink">{last4 ? `••••${last4}` : "—"}</span>. Tax, EPF, SOCSO and bank details are encrypted.
      </p>
      <Button
        size="sm"
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            setPii(await api<Pii>(`/api/hr/employees/${employeeId}/pii`));
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
        disabled={busy}
      >
        <Eye size={14} aria-hidden /> {busy ? "Loading…" : "Show details (logged)"}
      </Button>
      {error && <p className="text-[12px] text-negative">{error}</p>}
    </div>
  );
}
