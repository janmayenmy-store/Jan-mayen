"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Button, Input } from "@/components/ui";
import { api } from "@/lib/client-api";

/** Searchable checklist that saves the selected ids to an API as one list (replacing the previous selection). */
export function ChecklistPicker({
  url,
  method = "PUT",
  field = "productIds",
  options,
  selected,
  submitLabel = "Save",
  searchPlaceholder = "Search",
}: {
  url: string;
  method?: "PUT" | "POST";
  field?: string;
  options: { value: string; label: string }[];
  selected: string[];
  submitLabel?: string;
  searchPlaceholder?: string;
}) {
  const router = useRouter();
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(selected));
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const visible = useMemo(() => {
    const t = q.trim().toLowerCase();
    const list = t ? options.filter((o) => o.label.toLowerCase().includes(t)) : options;
    // Selected items first, so the current choice is visible without scrolling.
    return [...list].sort((a, b) => Number(chosen.has(b.value)) - Number(chosen.has(a.value)));
  }, [q, options, chosen]);
  const dirty = chosen.size !== selected.length || selected.some((s) => !chosen.has(s));

  async function save() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api<{ message?: string }>(url, { method, body: { [field]: [...chosen] } });
      setMsg({ ok: true, text: res?.message ?? "Saved." });
      router.refresh();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2.5">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={searchPlaceholder} aria-label={searchPlaceholder} />
      <div className="max-h-56 space-y-1 overflow-y-auto rounded-[12px] border border-line bg-white px-3 py-2">
        {visible.length === 0 ? (
          <p className="py-1 text-[12px] text-mist">No matches.</p>
        ) : (
          visible.slice(0, 300).map((o) => (
            <label key={o.value} className="flex items-center gap-2 text-[12.5px] text-ink">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-ink"
                checked={chosen.has(o.value)}
                onChange={(e) =>
                  setChosen((s) => {
                    const n = new Set(s);
                    if (e.target.checked) n.add(o.value);
                    else n.delete(o.value);
                    return n;
                  })
                }
              />
              {o.label}
            </label>
          ))
        )}
      </div>
      <div className="flex items-center gap-3">
        <Button type="button" variant="primary" size="sm" disabled={busy || !dirty} onClick={save}>
          {busy ? "Saving…" : submitLabel}
        </Button>
        <span className="text-[11.5px] text-mist">{chosen.size} selected</span>
        {msg && <span className={msg.ok ? "text-[12px] text-positive" : "text-[12px] text-negative"}>{msg.text}</span>}
      </div>
    </div>
  );
}
