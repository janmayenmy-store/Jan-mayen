import Link from "next/link";
import { Plus } from "lucide-react";
import { SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, EmptyState, LinkButton, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { listRequisitions } from "@/lib/services/purchasing-queries";
import { reqTone } from "../tones";

export const metadata = { title: "Requisitions" };

const STATUSES = ["draft", "submitted", "approved", "rejected", "converted"].map((s) => ({ value: s, label: label(s) }));

export default async function RequisitionsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("purchasing.view");
  const params = await readParams(searchParams);
  const rows = await listRequisitions({ status: params.status });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SelectFilter basePath="/purchasing/requisitions" params={params} name="status" label="All statuses" options={STATUSES} />
        {can(user.role, "purchasing.manage") && (
          <LinkButton href="/purchasing/requisitions/new" variant="primary">
            <Plus size={15} aria-hidden /> New requisition
          </LinkButton>
        )}
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No requisitions" description="A requisition asks for stock to be bought. Once approved it becomes one draft purchase order per supplier." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Requisition</th>
                  <th>Requested by</th>
                  <th>Needed by</th>
                  <th className="r">Items</th>
                  <th className="r">Units</th>
                  <th className="r">Estimate</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/purchasing/requisitions/${r.id}`} className="num font-semibold hover:underline">
                        {r.requisition_no}
                      </Link>
                      <div className="text-[11.5px] text-mist">{formatDate(r.created_at)}</div>
                    </td>
                    <td>{r.requested_by ?? "—"}</td>
                    <td className="num">{formatDate(r.needed_by)}</td>
                    <td className="r num">{r.lines}</td>
                    <td className="r num">{formatNumber(r.units)}</td>
                    <td className="r num">{r.estimate == null ? <span className="text-mist">Not estimated</span> : formatMYR(r.estimate)}</td>
                    <td>
                      <Badge tone={reqTone(r.status)}>{label(r.status)}</Badge>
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
