import Link from "next/link";
import { EntityForm, type FieldDef } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, EmptyState, LinkButton, Notice, Table } from "@/components/ui";
import { can } from "@/lib/auth/rbac";
import { requireUser } from "@/lib/auth/session";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { listPartners, shareTotal } from "@/lib/services/partners";

export const metadata = { title: "Partners" };

const pct = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;

const ledger = (code: string) => `/accounting/ledger?${new URLSearchParams({ account: code, period: "custom", from: "2000-01-01", to: localDate() })}`;

const FIELDS: FieldDef[] = [
  { name: "name", label: "Name", required: true, hint: "As in the LLP agreement" },
  { name: "profitSharePct", label: "Profit share (%)", type: "number", step: "0.01", min: 0, max: 100, required: true, hint: "Up to two decimals" },
  { name: "joinedOn", label: "Joined on", type: "date" },
  { name: "note", label: "Note", type: "textarea", span: 2, rows: 2, placeholder: "e.g. ratio per the LLP agreement dated …" },
];

export default async function PartnersPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const manage = can(user.role, "accounting.lock");
  const partners = await listPartners();
  const total = shareTotal(partners);
  const editing = manage && params.edit ? partners.find((p) => p.id === params.edit) : undefined;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-3xl text-[13px] text-graphite">
          Each partner has a capital account and a current account. Closing a year credits each current account with the partner&rsquo;s share of the profit. Record drawings against the partner&rsquo;s current account by journal to see them per partner.
        </p>
        <LinkButton href="/accounting/year-end">Back to year-end</LinkButton>
      </div>

      {partners.length > 0 && !total.complete && (
        <Notice tone="caution" title="Shares do not add up to 100%">
          The active partners&rsquo; shares add up to {pct(total.bps)}. A year cannot be closed until they add up to exactly 100%.
        </Notice>
      )}

      <Card>
        <CardHeader title="Partners" description={partners.length ? `Active partners' shares: ${pct(total.bps)}` : undefined} />
        <CardBody className={partners.length ? "p-0" : undefined}>
          {partners.length === 0 ? (
            <EmptyState title="No partners yet" description="Add each partner with their profit-sharing ratio from the LLP agreement. Their capital and current accounts are created with them." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Partner</th>
                  <th className="r">Share</th>
                  <th>Capital account</th>
                  <th className="r">Balance</th>
                  <th>Current account</th>
                  <th className="r">Balance</th>
                  <th>Joined</th>
                  <th>Status</th>
                  {manage && <th />}
                </tr>
              </thead>
              <tbody>
                {partners.map((p) => (
                  <tr key={p.id}>
                    <td className="font-semibold">
                      {p.name}
                      {p.note && <span className="block max-w-[260px] truncate text-[11.5px] font-normal text-mist">{p.note}</span>}
                    </td>
                    <td className="r num">{pct(p.profitShareBps)}</td>
                    <td className="num">
                      <Link href={ledger(p.capitalCode)} className="hover:underline">
                        {p.capitalCode}
                      </Link>
                    </td>
                    <td className="r num">{formatMYR(p.capitalBalance)}</td>
                    <td className="num">
                      <Link href={ledger(p.currentCode)} className="hover:underline">
                        {p.currentCode}
                      </Link>
                    </td>
                    <td className="r num">{formatMYR(p.currentBalance)}</td>
                    <td>{p.joinedOn ? formatDate(p.joinedOn) : <span className="text-mist">—</span>}</td>
                    <td>{p.isActive ? <Badge tone="positive">Active</Badge> : <Badge>Left{p.leftOn ? ` ${formatDate(p.leftOn)}` : ""}</Badge>}</td>
                    {manage && (
                      <td className="r">
                        <Link href={`/accounting/year-end/partners?edit=${p.id}`} className="text-[12.5px] font-semibold text-ink hover:underline">
                          Edit
                        </Link>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      {manage && (
        <div className="grid gap-5 xl:grid-cols-2 xl:items-start">
          {editing && (
            <Card>
              <CardHeader
                title={`Edit ${editing.name}`}
                description="A new ratio applies from the next close; closed years keep the ratios they were closed with. If the ratio changed part-way through a year, adjust the allocation by journal after closing."
              />
              <CardBody>
                <EntityForm
                  key={editing.id}
                  url={`/api/accounting/partners/${editing.id}`}
                  method="PATCH"
                  submitLabel="Save partner"
                  redirectTemplate="/accounting/year-end/partners"
                  initial={{ name: editing.name, profitSharePct: editing.profitShareBps / 100, joinedOn: editing.joinedOn ?? "", leftOn: editing.leftOn ?? "", isActive: editing.isActive, note: editing.note ?? "" }}
                  fields={[
                    ...FIELDS.slice(0, 3),
                    { name: "leftOn", label: "Left on", type: "date" },
                    { name: "isActive", label: "Active partner", type: "checkbox", hint: "untick when the partner leaves; only active partners share profit" },
                    FIELDS[3],
                  ]}
                />
              </CardBody>
            </Card>
          )}
          <Card>
            <CardHeader title="Add a partner" description="Creates the partner's capital account (3001, 3002 …) and current account (3301, 3302 …)." />
            <CardBody>
              <EntityForm url="/api/accounting/partners" submitLabel="Add partner" redirectTemplate="/accounting/year-end/partners" fields={FIELDS} />
            </CardBody>
          </Card>
        </div>
      )}
    </div>
  );
}
