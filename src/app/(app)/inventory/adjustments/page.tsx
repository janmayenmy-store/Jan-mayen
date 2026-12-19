import Link from "next/link";
import { Plus } from "lucide-react";
import { SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, EmptyState, LinkButton, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate } from "@/lib/dates";
import { formatNumber } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { ADJUSTMENT_REASONS, type AdjustmentReason } from "@/lib/services/inventory-ops";
import { listAdjustments } from "@/lib/services/inventory-queries";
import { docTone } from "../tones";

export const metadata = { title: "Stock adjustments" };

export default async function AdjustmentsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("inventory.view");
  const params = await readParams(searchParams);
  const rows = await listAdjustments({ status: params.status });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SelectFilter basePath="/inventory/adjustments" params={params} name="status" label="Status" options={["draft", "posted"].map((s) => ({ value: s, label: label(s) }))} />
        {can(user.role, "inventory.manage") && (
          <LinkButton href="/inventory/adjustments/new" variant="primary">
            <Plus size={15} aria-hidden /> New adjustment
          </LinkButton>
        )}
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No adjustments" description="Record count corrections, found stock, damage, write-offs, samples and influencer gifts. Each posting is valued at average cost in the ledger." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Adjustment</th>
                  <th>Reason</th>
                  <th>Location</th>
                  <th className="r">Lines</th>
                  <th className="r">Units</th>
                  <th>By</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <Link href={`/inventory/adjustments/${a.id}`} className="num font-semibold hover:underline">
                        {a.adjustment_no}
                      </Link>
                      <div className="text-[11.5px] text-mist">{formatDate(a.posted_at ?? a.created_at)}</div>
                    </td>
                    <td className="text-[12.5px]">
                      {ADJUSTMENT_REASONS[a.reason as AdjustmentReason] ?? a.reason}
                      {a.note && <div className="max-w-[260px] truncate text-mist">{a.note}</div>}
                    </td>
                    <td>{a.warehouse}</td>
                    <td className="r num">{a.lines}</td>
                    <td className="r num">{formatNumber(a.units)}</td>
                    <td className="text-[12.5px]">{a.created_by ?? "—"}</td>
                    <td>
                      <Badge tone={docTone(a.status)}>{label(a.status)}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
    </>
  );
}
