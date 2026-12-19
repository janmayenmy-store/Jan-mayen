import Link from "next/link";
import { notFound } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { ChecklistPicker } from "@/components/forms/checklist-picker";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMYR, formatNumber, formatPct } from "@/lib/money";
import { campaignOptions, productOptions } from "@/lib/services/marketing";
import { linkedProductWindow, postDetail, serviceLabel } from "@/lib/services/social-queries";

export const metadata = { title: "Post" };

const METRIC_LABEL: Record<string, string> = {
  reach: "Reach",
  impressions: "Impressions",
  views: "Views",
  clicks: "Clicks",
  reactions: "Reactions",
  likes: "Likes",
  comments: "Comments",
  shares: "Shares",
  reposts: "Reposts",
  saves: "Saves",
  follows: "Follows",
};
const MATCHED: Record<string, string> = { link: "from the post's link", title: "from the product name", manual: "chosen by hand" };
/** Buffer metric names → the ERP's names (the same aliases the sync uses). */
const ALIAS: Record<string, string> = { replies: "comments", retweets: "reposts", videoviews: "views", linkclicks: "clicks", engagementrate: "rate" };
const norm = (type: string) => {
  const k = type.toLowerCase().replace(/[^a-z]/g, "");
  return ALIAS[k] ?? k;
};
const metricLabel = (type: string) => (norm(type) === "rate" ? "Eng. rate" : (METRIC_LABEL[norm(type)] ?? type));
const metricValue = (type: string, v: number) => (norm(type) === "rate" ? `${v.toFixed(2)}%` : formatNumber(v));

export default async function PostPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("social.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const p = await postDetail(id);
  if (!p) notFound();
  const manage = can(user.role, "social.manage");
  const [campaigns, products, window] = await Promise.all([
    manage ? campaignOptions() : Promise.resolve([]),
    manage ? productOptions() : Promise.resolve([]),
    linkedProductWindow(id, p.sentAt),
  ]);
  const reported = Object.entries(p.metrics).filter(([, v]) => v !== null);
  const missing = Object.entries(p.metrics).filter(([, v]) => v === null).map(([k]) => METRIC_LABEL[k] ?? k);
  const snapshotKeys = [...new Set(p.snapshots.flatMap((s) => Object.keys(s.metrics)))].sort();
  const known = new Set([...Object.keys(METRIC_LABEL), "rate"]);
  const extra = p.rawMetrics.filter((m) => !known.has(norm(m.type)));

  return (
    <div className="space-y-6">
      <Link href="/social/posts" className="text-[12.5px] text-mist hover:text-ink">
        ← Posts
      </Link>

      <Card>
        <CardHeader
          title={`${serviceLabel(p.service)} · ${p.channel}`}
          description={`${p.sentAt ? formatDateTime(p.sentAt) : "Not sent"}${p.format ? ` · ${p.format}` : ""}${p.via ? ` · via ${p.via}` : ""}`}
          actions={
            <div className="flex items-center gap-2">
              {p.source === "csv" && <Badge tone="neutral">CSV import</Badge>}
              {p.link && (
                <a href={p.link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[12px] font-medium text-graphite hover:text-ink">
                  Open post <ExternalLink size={12} aria-hidden />
                </a>
              )}
            </div>
          }
        />
        <CardBody className="space-y-3">
          <p className="whitespace-pre-line text-[13px] leading-relaxed text-ink">{p.text?.trim() || "(no text)"}</p>
          {p.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {p.tags.map((t) => (
                <Badge key={t} tone="neutral">
                  {t}
                </Badge>
              ))}
            </div>
          )}
        </CardBody>
      </Card>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Metrics" description={p.metricsUpdatedAt ? `As reported at ${formatDateTime(p.metricsUpdatedAt)}` : "The network has not reported metrics for this post yet"} />
          <CardBody className="space-y-4">
            <DefinitionList
              items={[
                { label: "Engagements", value: formatNumber(p.engagements) },
                { label: "Engagement rate", value: p.engagementRate === null ? "—" : formatPct(p.engagementRate) },
                ...reported.map(([k, v]) => ({ label: METRIC_LABEL[k] ?? k, value: formatNumber(v as number) })),
                ...extra.map((m) => ({ label: m.type, value: `${formatNumber(m.value)}${m.unit ? ` ${m.unit}` : ""}` })),
              ]}
            />
            {missing.length > 0 && <p className="text-[11.5px] text-mist">Not reported for this post: {missing.join(", ")}.</p>}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Campaign" description={p.campaign ? undefined : "Not linked to a campaign"} />
          <CardBody className="space-y-4">
            {p.campaignId && (
              <Link href={`/marketing/campaigns/${p.campaignId}`} className="block font-semibold hover:underline">
                {p.campaign}
              </Link>
            )}
            {manage ? (
              <EntityForm
                url={`/api/social/posts/${id}/campaign`}
                columns={1}
                submitLabel="Save"
                initial={{ campaignId: p.campaignId ?? "" }}
                fields={[{ name: "campaignId", label: "Campaign", type: "select", options: campaigns, hint: "A choice made here is kept by later Buffer syncs" }]}
              />
            ) : null}
            <p className="text-[11.5px] text-mist">Linking a post adds its engagement to the campaign&apos;s activity. It does not add sales; those come only from orders with the campaign&apos;s UTM value or codes.</p>
          </CardBody>
        </Card>
      </div>

      {p.snapshots.length > 1 && (
        <Card>
          <CardHeader title="Metric history" description="One reading per day the metrics changed, as synced from Buffer" />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Date</th>
                  {snapshotKeys.map((k) => (
                    <th key={k} className="r">
                      {metricLabel(k)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {p.snapshots.map((s) => (
                  <tr key={s.date}>
                    <td>{formatDate(s.date)}</td>
                    {snapshotKeys.map((k) => (
                      <td key={k} className="r num">
                        {s.metrics[k] === undefined ? "—" : metricValue(k, s.metrics[k])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
        </Card>
      )}

      <Card>
        <CardHeader title="Products in this post" description="Found from product links in the post, or chosen by hand" />
        <CardBody className="space-y-5">
          {p.products.length === 0 ? (
            <p className="text-[12.5px] text-mist">No products linked.</p>
          ) : (
            <>
              {window && (
                <Notice tone="info" title={`Sales of these products ${window.days} days before and after the post`}>
                  From all orders, not only ones that came from the post: other promotions, stock and the season move these numbers too.{" "}
                  {!window.complete && "The days after the post are not over yet."}
                </Notice>
              )}
              <Table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Linked</th>
                    <th className="r">Units before</th>
                    <th className="r">Units after</th>
                    <th className="r">Sales before</th>
                    <th className="r">Sales after</th>
                  </tr>
                </thead>
                <tbody>
                  {p.products.map((pr) => {
                    const w = window?.rows.find((r) => r.id === pr.id);
                    return (
                      <tr key={pr.id}>
                        <td>
                          <Link href={`/products/${pr.id}`} className="font-medium hover:underline">
                            {pr.title}
                          </Link>
                        </td>
                        <td className="text-[12px] text-graphite">{MATCHED[pr.matchedBy] ?? pr.matchedBy}</td>
                        <td className="r num">{w ? formatNumber(w.unitsBefore) : "—"}</td>
                        <td className="r num">{w ? formatNumber(w.unitsAfter) : "—"}</td>
                        <td className="r num">{w ? formatMYR(w.salesBefore) : "—"}</td>
                        <td className="r num">{w ? formatMYR(w.salesAfter) : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            </>
          )}
          {manage && (
            <details className="rounded-[14px] border border-line px-4 py-3">
              <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Choose products</summary>
              <div className="mt-3">
                <ChecklistPicker url={`/api/social/posts/${id}/products`} options={products} selected={p.products.map((x) => x.id)} submitLabel="Save products" searchPlaceholder="Search products" />
              </div>
            </details>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
