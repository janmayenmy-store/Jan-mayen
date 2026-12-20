import Link from "next/link";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatMYR } from "@/lib/money";
import { reconcileAll, type Reconciliation } from "@/lib/services/reconciliation";

export const metadata = { title: "Control account reconciliation" };

const rm = (sen: number) => formatMYR(sen / 100);

function StatusBadge({ r }: { r: Reconciliation }) {
  if (r.status === "nil") return <Badge tone="positive">Nil difference</Badge>;
  if (r.status === "rounding") return <Badge tone="info">Within rounding ({rm(r.differenceSen)})</Badge>;
  return <Badge tone="negative">Difference {rm(r.differenceSen)}</Badge>;
}

/** The ledger balance, built up from the subledger and the listed timing items. */
function Bridge({ r }: { r: Reconciliation }) {
  return (
    <Table>
      <tbody>
        <tr>
          <td>{r.subledgerLabel}</td>
          <td className="r num">{rm(r.subledgerSen)}</td>
        </tr>
        {r.items.map((i) => (
          <tr key={i.label}>
            <td>
              {i.amountSen < 0 ? "Less: " : "Add: "}
              {i.label}
              {i.detail && <div className="text-[11.5px] text-mist">{i.detail}</div>}
            </td>
            <td className="r num">{rm(i.amountSen)}</td>
          </tr>
        ))}
        <tr>
          <td className={r.differenceSen ? "font-semibold text-negative" : "text-mist"}>Unexplained difference</td>
          <td className={r.differenceSen ? "r num font-semibold text-negative" : "r num text-mist"}>{rm(r.differenceSen)}</td>
        </tr>
        <tr className="font-semibold">
          <td>
            Ledger balance, {r.code} {r.name}
          </td>
          <td className="r num">{rm(r.glSen)}</td>
        </tr>
      </tbody>
    </Table>
  );
}

export default async function ReconciliationPage() {
  const user = await requireUser("accounting.view");
  const manage = can(user.role, "accounting.manage");
  const { receivables: ar, payables: ap, inventory: inv, assetCost, assetDepreciation, allClear } = await reconcileAll();
  const legacy = ap.rows.filter((r) => r.legacyExpenseSen);

  return (
    <div className="space-y-6">
      <Notice tone={allClear ? "positive" : "caution"} title={allClear ? "Each control account agrees with its subledger" : "At least one control account does not agree with its subledger"}>
        Receivables, payables, inventory and fixed assets in the ledger are compared with the documents behind them: orders, supplier invoices and payments, stock on hand and the asset register. Timing items are listed; anything left is an unexplained difference to investigate before the period is locked. Figures are as at now. Goods received not invoiced (2100) is not reconciled here yet.
      </Notice>

      <Card>
        <CardHeader title="1100 Accounts receivable" description="Outstanding on each posted Shopify order (total less money received), compared order by order with the ledger." actions={<StatusBadge r={ar} />} />
        <CardBody className="space-y-4">
          <Bridge r={ar} />
          {ar.otherPostingsSen !== 0 && (
            <Notice tone="negative" title={`${rm(ar.otherPostingsSen)} was posted to 1100 from outside orders and manual journals`}>
              Nothing in the ERP should do this. Find the entries in the journal (account 1100) and reverse them.
            </Notice>
          )}
          {ar.unposted.orders > 0 && (
            <p className="text-[12.5px] text-graphite">
              {ar.unposted.orders} order(s) with {rm(ar.unposted.outstandingSen)} outstanding are not yet posted to the ledger, so they are in neither figure. Post them from the Accounting overview.
            </p>
          )}
          {ar.differences.length > 0 && (
            <Table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th className="r">Outstanding</th>
                  <th className="r">Ledger</th>
                  <th className="r">Difference</th>
                </tr>
              </thead>
              <tbody>
                {ar.differences.map((d) => (
                  <tr key={`${d.orderId}-${d.orderNumber}`}>
                    <td>{d.orderId ? <Link href={`/orders/${d.orderId}`} className="font-semibold hover:underline">{d.orderNumber}</Link> : d.orderNumber}</td>
                    <td className="r num">{rm(d.outstandingSen)}</td>
                    <td className="r num">{rm(d.glSen)}</td>
                    <td className="r num text-negative">{rm(d.differenceSen)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="2000 Accounts payable" description="Open supplier invoices less payments not yet allocated, per supplier, compared with the ledger." actions={<StatusBadge r={ap} />} />
        <CardBody className="space-y-4">
          <Bridge r={ap} />
          {legacy.length > 0 && (
            <Notice tone="caution" title={`${legacy.length} supplier(s) have unpaid expenses recorded before supplier invoices were used`}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>They are in the ledger but cannot be paid or allocated under Purchasing. Converting gives each a supplier invoice record; it posts nothing new.</span>
                {manage && (
                  <ActionButton url="/api/accounting/reconciliation/convert-expenses" size="sm" confirm="Create supplier invoice records for these expenses? No new ledger entries are posted.">
                    Convert to supplier invoices
                  </ActionButton>
                )}
              </div>
            </Notice>
          )}
          {ap.rows.length > 0 && (
            <Table>
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th className="r">Open invoices</th>
                  <th className="r">Unallocated payments</th>
                  <th className="r">Unused credit notes</th>
                  <th className="r">Manual</th>
                  <th className="r">Older expenses</th>
                  <th className="r">Ledger</th>
                  <th className="r">Difference</th>
                </tr>
              </thead>
              <tbody>
                {ap.rows.map((r) => (
                  <tr key={r.supplierId ?? "none"}>
                    <td>{r.supplierId ? <Link href={`/purchasing/payments?supplier=${r.supplierId}`} className="font-semibold hover:underline">{r.supplier}</Link> : <span className="text-negative">{r.supplier}</span>}</td>
                    <td className="r num">{rm(r.openInvoicesSen)}</td>
                    <td className="r num">{r.unallocatedSen ? rm(-r.unallocatedSen) : "—"}</td>
                    <td className="r num">{r.unappliedCreditSen ? rm(-r.unappliedCreditSen) : "—"}</td>
                    <td className="r num">{r.manualSen ? rm(r.manualSen) : "—"}</td>
                    <td className="r num">{r.legacyExpenseSen ? rm(r.legacyExpenseSen) : "—"}</td>
                    <td className="r num">{rm(r.glSen)}</td>
                    <td className={r.differenceSen ? "r num font-semibold text-negative" : "r num text-mist"}>{r.differenceSen ? rm(r.differenceSen) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="1200 Inventory" description="Stock valuation at average cost, compared with the ledger after timing items." actions={<StatusBadge r={inv} />} />
        <CardBody className="space-y-4">
          <Bridge r={inv} />
          <p className="text-[12.5px] text-graphite">
            Up to {rm(inv.toleranceSen)} (a sen per stocked variant and location) is treated as unit-cost rounding.
            {inv.valuation.unitsWithoutCost > 0 && ` ${inv.valuation.unitsWithoutCost} unit(s) on hand have no cost and are valued at nil; add their cost in Shopify or on the variant.`}
          </p>
          {inv.unpostedDays.length > 0 && manage && (
            <ActionButton url="/api/accounting/post-orders" size="sm">
              Post unposted Shopify activity
            </ActionButton>
          )}
          {inv.unshipped.length > 0 && (
            <Table>
              <thead>
                <tr>
                  <th>Order costed before its stock left</th>
                  <th className="r">Cost</th>
                </tr>
              </thead>
              <tbody>
                {inv.unshipped.map((o) => (
                  <tr key={o.orderId}>
                    <td>
                      <Link href={`/orders/${o.orderId}`} className="font-semibold hover:underline">
                        {o.orderNumber}
                      </Link>
                    </td>
                    <td className="r num">{rm(o.costSen)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title={`${assetCost.code} Fixed assets at cost`}
          description="Cost of the assets in the register that are still held, compared with the fixed-asset cost accounts."
          actions={<StatusBadge r={assetCost} />}
        />
        <CardBody className="space-y-4">
          <Bridge r={assetCost} />
          {assetCost.items.length > 0 && (
            <p className="text-[12.5px] text-graphite">
              <Link href="/accounting/assets" className="font-semibold hover:underline">
                Register the invoice lines
              </Link>{" "}
              listed on the Fixed assets page so they are depreciated.
            </p>
          )}
          {assetCost.differenceSen !== 0 && (
            <p className="text-[12.5px] text-graphite">
              A difference usually means a cost posted before the register existed. Register it on the Fixed assets page as &ldquo;Already in the ledger&rdquo;.
            </p>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title={`${assetDepreciation.code} Accumulated depreciation`}
          description="Depreciation the register has charged on assets still held, compared with the accumulated depreciation accounts."
          actions={<StatusBadge r={assetDepreciation} />}
        />
        <CardBody>
          <Bridge r={assetDepreciation} />
        </CardBody>
      </Card>
    </div>
  );
}
