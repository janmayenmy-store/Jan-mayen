import Link from "next/link";
import { Plus } from "lucide-react";
import { SearchBox, SelectFilter } from "@/components/forms/filters";
import { Card, CardBody, EmptyState, LinkButton, PageHeader, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatMYR, formatPct } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { listSuppliers } from "@/lib/services/purchasing-queries";

export const metadata = { title: "Suppliers" };

export default async function SuppliersPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("suppliers.view");
  const params = await readParams(searchParams);
  const rows = await listSuppliers({ q: params.q, status: params.status });
  const money = can(user.role, "purchasing.view") || can(user.role, "accounting.view");

  return (
    <>
      <PageHeader
        title="Suppliers"
        description="Spend and payables come from posted supplier invoices; on-time and fill rates from posted goods receipts."
        actions={
          can(user.role, "suppliers.manage") && (
            <LinkButton href="/suppliers/new" variant="primary">
              <Plus size={15} aria-hidden /> Add supplier
            </LinkButton>
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchBox basePath="/suppliers" params={params} placeholder="Name, code or contact" />
        <SelectFilter basePath="/suppliers" params={params} name="status" label="Status" options={[{ value: "active", label: "Active" }, { value: "inactive", label: "Inactive" }]} />
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No suppliers" description={params.q ? "Nothing matches your search." : "Add the suppliers you buy fabric, garments and services from."} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th>Contact</th>
                  <th>Terms</th>
                  <th className="r">Orders</th>
                  {money && <th className="r">Spend</th>}
                  {money && <th className="r">Owed</th>}
                  <th className="r">On time</th>
                  <th className="r">Fill rate</th>
                  <th className="r">Lead time</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <Link href={`/suppliers/${s.id}`} className="font-semibold hover:underline">
                        {s.name}
                      </Link>
                      <div className="text-[11.5px] text-mist">
                        {s.code}
                        {s.country && s.country !== "MY" ? ` · ${s.country}` : ""}
                        {!s.isActive && " · inactive"}
                      </div>
                    </td>
                    <td className="text-[12.5px]">
                      {s.contactName ?? "—"}
                      {s.email && <div className="text-mist">{s.email}</div>}
                    </td>
                    <td className="text-[12.5px]">
                      {s.paymentTermsDays} days{s.currency !== "MYR" && <span className="text-mist"> · {s.currency}</span>}
                    </td>
                    <td className="r num">{s.perf?.orders ?? 0}</td>
                    {money && <td className="r num">{formatMYR(s.perf?.spend ?? 0)}</td>}
                    {money && (
                      <td className="r num">
                        {formatMYR(s.perf?.openPayables ?? 0)}
                        {(s.perf?.overdue ?? 0) > 0 && <div className="text-[11.5px] text-negative">{formatMYR(s.perf?.overdue)} overdue</div>}
                      </td>
                    )}
                    <td className="r num">{s.perf?.onTimeRate == null ? "—" : formatPct(s.perf.onTimeRate, 0)}</td>
                    <td className="r num">{s.perf?.fillRate == null ? "—" : formatPct(s.perf.fillRate, 0)}</td>
                    <td className="r num">{s.perf?.avgLeadDays == null ? <span className="text-mist">{s.defaultLeadTimeDays}d set</span> : `${s.perf.avgLeadDays}d`}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
      <p className="mt-3 text-[11.5px] text-mist">
        On time: share of orders whose first receipt was on or before the expected date. Fill rate: units received ÷ units ordered on completed orders. Lead time: order date to first receipt. A dash means there is not yet
        enough history.
      </p>
    </>
  );
}
