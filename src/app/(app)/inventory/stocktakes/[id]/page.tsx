import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDateTime } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { label } from "@/lib/status";
import { stocktakeDetail } from "@/lib/services/inventory-queries";
import { docTone } from "../../tones";
import { CountSheet } from "./count-sheet";

export const metadata = { title: "Stocktake" };

export default async function StocktakePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("inventory.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await stocktakeDetail(id);
  if (!d) notFound();
  const { st, warehouse, lines } = d;
  const manage = can(user.role, "inventory.manage");
  const valuation = can(user.role, "inventory.valuation");
  const counted = lines.filter((l) => l.countedQty != null);
  // After posting, the snapshot (system qty at start) vs count is the record of what was found.
  const diffs = counted.filter((l) => l.countedQty !== l.systemQty);
  const diffValue = diffs.reduce((a, l) => (l.unitCost == null ? a : a + (l.countedQty! - l.systemQty) * Number(l.unitCost)), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/inventory/stocktakes" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> Stocktakes
          </Link>
          <h2 className="flex flex-wrap items-center gap-3 text-[22px] font-bold tracking-tight text-ink">
            <span className="num">{st.stocktakeNo}</span> <Badge tone={docTone(st.status)}>{label(st.status)}</Badge>
          </h2>
          <p className="mt-1 text-[13px] text-graphite">
            {warehouse.name} · {formatNumber(lines.length)} lines · started {formatDateTime(st.createdAt)}
            {d.createdByName ? ` by ${d.createdByName}` : ""}
          </p>
        </div>
        {manage && st.status === "counting" && (
          <ActionButton url={`/api/inventory/stocktakes/${id}`} body={{ action: "cancel" }} variant="ghost" confirm="Cancel this stocktake? Counts are kept for reference but nothing is posted.">
            Cancel stocktake
          </ActionButton>
        )}
      </div>

      {st.status === "counting" && manage ? (
        <Card>
          <CardHeader title="Count sheet" description="Counts save to the server; you can stop and continue later. Change = counted − on hand now, which is what posting applies." />
          <CardBody>
            <CountSheet
              id={id}
              canPost={manage}
              lines={lines.map((l) => ({ id: l.id, product: l.product, variant: l.variant, sku: l.sku, barcode: l.barcode, color: l.color, size: l.size, systemQty: l.systemQty, currentQty: l.currentQty, countedQty: l.countedQty }))}
            />
          </CardBody>
        </Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-3 lg:items-start">
          <Card className="lg:col-span-2">
            <CardHeader title={st.status === "posted" ? "Differences found" : "Counts"} description={`${formatNumber(counted.length)} of ${formatNumber(lines.length)} lines counted; ${formatNumber(diffs.length)} differ from the system quantity at the start.`} />
            <CardBody className="p-0">
              <Table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Colour / size</th>
                    <th className="r">System</th>
                    <th className="r">Counted</th>
                    <th className="r">Difference</th>
                    {valuation && <th className="r">Value</th>}
                  </tr>
                </thead>
                <tbody>
                  {(st.status === "posted" ? diffs : counted).slice(0, 500).map((l) => {
                    const diff = l.countedQty! - l.systemQty;
                    return (
                      <tr key={l.id}>
                        <td>
                          {l.product}
                          <div className="num text-[11.5px] text-mist">{l.sku ?? "No SKU"}</div>
                        </td>
                        <td className="text-[12.5px]">{[l.color, l.size].filter(Boolean).join(" / ") || "—"}</td>
                        <td className="r num">{l.systemQty}</td>
                        <td className="r num">{l.countedQty}</td>
                        <td className={diff > 0 ? "r num text-positive" : diff < 0 ? "r num text-negative" : "r num"}>{diff > 0 ? `+${diff}` : diff}</td>
                        {valuation && <td className="r num">{l.unitCost == null ? "—" : formatMYR(diff * Number(l.unitCost))}</td>}
                      </tr>
                    );
                  })}
                  {valuation && diffs.length > 0 && (
                    <tr className="font-semibold">
                      <td colSpan={5}>Net difference at today&apos;s average cost</td>
                      <td className="r num">{formatMYR(diffValue)}</td>
                    </tr>
                  )}
                </tbody>
              </Table>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Details" />
            <CardBody>
              <DefinitionList
                items={[
                  { label: "Posted", value: st.postedAt ? `${d.postedByName ?? "—"}, ${formatDateTime(st.postedAt)}` : null },
                  { label: "Note", value: st.note ? <span className="whitespace-pre-line">{st.note}</span> : null },
                  { label: "Ledger", value: st.status === "posted" ? "Posted variance is booked to 5010 Inventory shrinkage & write-offs at average cost when posted." : null },
                  { label: "Movements", value: st.status === "posted" ? <Link href={`/inventory/movements?q=${st.stocktakeNo}&period=ytd`} className="hover:underline">View movements</Link> : null },
                ]}
              />
            </CardBody>
          </Card>
        </div>
      )}
    </div>
  );
}
