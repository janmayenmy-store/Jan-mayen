"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Input, Select } from "@/components/ui";
import { api } from "@/lib/client-api";

type Row = { id: string; reorderPoint: number | null; reorderQty: number | null; leadTimeDays: number | null; preferredSupplierId: string | null; status: string };

/** Inline editor for one variant's ERP planning fields. */
export function VariantPlanning({ row, suppliers }: { row: Row; suppliers: { id: string; name: string }[] }) {
  const router = useRouter();
  const [v, setV] = useState({ reorderPoint: row.reorderPoint ?? "", reorderQty: row.reorderQty ?? "", leadTimeDays: row.leadTimeDays ?? "", preferredSupplierId: row.preferredSupplierId ?? "", status: row.status });
  const [state, setState] = useState<"idle" | "saving" | "saved" | string>("idle");
  const dirty =
    String(v.reorderPoint) !== String(row.reorderPoint ?? "") ||
    String(v.reorderQty) !== String(row.reorderQty ?? "") ||
    String(v.leadTimeDays) !== String(row.leadTimeDays ?? "") ||
    v.preferredSupplierId !== (row.preferredSupplierId ?? "") ||
    v.status !== row.status;
  const num = (x: string | number) => (x === "" ? null : Number(x));

  async function save() {
    setState("saving");
    try {
      await api(`/api/variants/${row.id}`, {
        method: "PATCH",
        body: { reorderPoint: num(v.reorderPoint), reorderQty: num(v.reorderQty), leadTimeDays: num(v.leadTimeDays), preferredSupplierId: v.preferredSupplierId || null, status: v.status },
      });
      setState("saved");
      router.refresh();
    } catch (err) {
      setState((err as Error).message);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Input aria-label="Reorder point" title="Reorder point" type="number" min={0} className="h-8 w-[88px] px-3 py-0 text-[12px]" placeholder="Default" value={v.reorderPoint} onChange={(e) => setV({ ...v, reorderPoint: e.target.value })} />
      <Input aria-label="Reorder quantity" title="Reorder quantity" type="number" min={0} className="h-8 w-[88px] px-3 py-0 text-[12px]" placeholder="Default" value={v.reorderQty} onChange={(e) => setV({ ...v, reorderQty: e.target.value })} />
      <Input aria-label="Lead time (days)" title="Lead time (days)" type="number" min={0} className="h-8 w-[88px] px-3 py-0 text-[12px]" placeholder="Default" value={v.leadTimeDays} onChange={(e) => setV({ ...v, leadTimeDays: e.target.value })} />
      <Select aria-label="Preferred supplier" className="h-8 w-40 py-0 pl-3 text-[12px]" value={v.preferredSupplierId} onChange={(e) => setV({ ...v, preferredSupplierId: e.target.value })}>
        <option value="">Product default</option>
        {suppliers.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </Select>
      <Select aria-label="Status" className="h-8 w-32 py-0 pl-3 text-[12px]" value={v.status} onChange={(e) => setV({ ...v, status: e.target.value })}>
        <option value="active">Active</option>
        <option value="discontinued">Discontinued</option>
      </Select>
      {dirty && (
        <Button size="sm" variant="primary" onClick={save} disabled={state === "saving"}>
          Save
        </Button>
      )}
      {state === "saved" && !dirty && <span className="text-[11px] text-positive">Saved</span>}
      {state !== "idle" && state !== "saving" && state !== "saved" && <span className="text-[11px] text-negative">{state}</span>}
    </div>
  );
}
