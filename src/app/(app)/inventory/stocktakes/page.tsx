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
import { listStocktakes } from "@/lib/services/inventory-queries";
import { docTone } from "../tones";

export const metadata = { title: "Stocktakes" };

export default async function StocktakesPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("inventory.view");
  const params = await readParams(searchParams);
  const rows = await listStocktakes({ status: params.status });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SelectFilter basePath="/inventory/stocktakes" params={params} name="status" label="Status" options={["counting", "posted", "cancelled"].map((s) => ({ value: s, label: label(s) }))} />
        {can(user.role, "inventory.manage") && (
          <LinkButton href="/inventory/stocktakes/new" variant="primary">
            <Plus size={15} aria-hidden /> New stocktake
          </LinkButton>
        )}
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No stocktakes" description="Count a warehouse (or part of it), then post to set on-hand to what was counted. Variances are booked to stock loss at average cost." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Stocktake</th>
                  <th>Location</th>
                  <th className="r">Counted</th>
                  <th className="r">Variances</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <Link href={`/inventory/stocktakes/${s.id}`} className="num font-semibold hover:underline">
                        {s.stocktake_no}
                      </Link>
                      <div className="text-[11.5px] text-mist">
                        {formatDate(s.posted_at ?? s.created_at)}
                        {s.note ? ` · ${s.note}` : ""}
                      </div>
                    </td>
                    <td>{s.warehouse}</td>
                    <td className="r num">
                      {formatNumber(s.counted)} / {formatNumber(s.lines)}
                    </td>
                    <td className={s.variances ? "r num text-caution" : "r num"}>{formatNumber(s.variances)}</td>
                    <td>
                      <Badge tone={docTone(s.status)}>{label(s.status)}</Badge>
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
