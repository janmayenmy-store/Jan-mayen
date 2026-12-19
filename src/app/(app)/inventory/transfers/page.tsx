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
import { listTransfers } from "@/lib/services/inventory-queries";
import { docTone } from "../tones";

export const metadata = { title: "Stock transfers" };

export default async function TransfersPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("inventory.view");
  const params = await readParams(searchParams);
  const rows = await listTransfers({ status: params.status });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SelectFilter basePath="/inventory/transfers" params={params} name="status" label="Status" options={["draft", "in_transit", "received", "cancelled"].map((s) => ({ value: s, label: label(s) }))} />
        {can(user.role, "inventory.manage") && (
          <LinkButton href="/inventory/transfers/new" variant="primary">
            <Plus size={15} aria-hidden /> New transfer
          </LinkButton>
        )}
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No transfers" description="Move stock between warehouses: ship it from one, then receive it at the other. Units that never arrive are written off on receipt." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Transfer</th>
                  <th>From</th>
                  <th>To</th>
                  <th className="r">Units</th>
                  <th className="r">Received</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <Link href={`/inventory/transfers/${t.id}`} className="num font-semibold hover:underline">
                        {t.transfer_no}
                      </Link>
                      <div className="text-[11.5px] text-mist">{formatDate(t.received_at ?? t.shipped_at ?? t.created_at)}</div>
                    </td>
                    <td>{t.from_warehouse}</td>
                    <td>{t.to_warehouse}</td>
                    <td className="r num">{formatNumber(t.units)}</td>
                    <td className={t.received != null && t.received < t.units ? "r num text-negative" : "r num"}>{t.received == null ? "—" : formatNumber(t.received)}</td>
                    <td>
                      <Badge tone={docTone(t.status)}>{label(t.status)}</Badge>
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
