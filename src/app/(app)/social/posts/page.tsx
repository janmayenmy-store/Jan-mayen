import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { PeriodFilter, SearchBox, SelectFilter } from "@/components/forms/filters";
import { ExportLinks } from "@/components/export-links";
import { Badge, Card, CardBody, EmptyState, Pagination, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { formatDateTime, parsePeriod } from "@/lib/dates";
import { formatNumber, formatPct } from "@/lib/money";
import { pageNumber, readParams, type SearchParams } from "@/lib/page";
import { campaignOptions } from "@/lib/services/marketing";
import { channelOptions, listPosts, serviceLabel } from "@/lib/services/social-queries";

export const metadata = { title: "Posts" };

const n = (v: number | null) => (v === null ? "—" : formatNumber(v));

export default async function PostsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("social.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "30d");
  const page = pageNumber(params);
  const [data, channels, campaigns] = await Promise.all([
    listPosts({ from: period.start, to: period.end, channel: params.channel, campaign: params.campaign, source: params.source, q: params.q, sort: params.sort, page }),
    channelOptions(),
    campaignOptions({ includeCancelled: true }),
  ]);
  const qs = new URLSearchParams(
    Object.entries({ period: params.period, from: params.from, to: params.to, channel: params.channel, campaign: params.campaign, source: params.source, q: params.q, sort: params.sort }).filter(([, v]) => v) as [string, string][],
  ).toString();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodFilter basePath="/social/posts" params={params} preset={period.preset} start={period.start} end={period.end} />
          <SelectFilter basePath="/social/posts" params={params} name="channel" label="Channel" emptyLabel="All channels" options={channels} />
          <SelectFilter basePath="/social/posts" params={params} name="campaign" label="Campaign" emptyLabel="Any campaign" options={[{ value: "none", label: "Not in a campaign" }, ...campaigns]} />
          <SelectFilter basePath="/social/posts" params={params} name="source" label="Source" emptyLabel="Buffer and CSV" options={[{ value: "buffer", label: "Buffer" }, { value: "csv", label: "CSV import" }]} />
          <SelectFilter
            basePath="/social/posts"
            params={params}
            name="sort"
            label="Sort"
            emptyLabel="Newest first"
            options={[
              { value: "engagements", label: "Most engagements" },
              { value: "reach", label: "Highest reach" },
              { value: "views", label: "Most views" },
              { value: "rate", label: "Highest engagement rate" },
            ]}
          />
          <SearchBox basePath="/social/posts" params={params} placeholder="Text, link or tag" />
        </div>
        <ExportLinks href={`/api/social/posts/export?${qs}`} />
      </div>

      <Card>
        <CardBody className="p-0">
          {data.rows.length === 0 ? (
            <EmptyState title="No posts" description="Published posts appear here after a Buffer sync or a post analytics CSV import." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Post</th>
                  <th className="r">Reach</th>
                  <th className="r">Views</th>
                  <th className="r">Clicks</th>
                  <th className="r">Engagements</th>
                  <th className="r">Rate</th>
                  <th>Campaign</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((p) => (
                  <tr key={p.id}>
                    <td className="max-w-[440px]">
                      <div className="flex items-start gap-1.5">
                        <Link href={`/social/posts/${p.id}`} className="line-clamp-2 text-[12.5px] font-medium hover:underline">
                          {p.text?.trim() || "(no text)"}
                        </Link>
                        {p.link && (
                          <a href={p.link} target="_blank" rel="noopener noreferrer" className="mt-0.5 shrink-0 text-mist hover:text-ink" aria-label="Open the post on the network">
                            <ExternalLink size={12} />
                          </a>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-mist">
                        <span>
                          {serviceLabel(p.service)} · {p.channel} · {p.sentAt ? formatDateTime(p.sentAt) : "—"}
                          {p.format ? ` · ${p.format}` : ""}
                        </span>
                        {p.source === "csv" && <Badge tone="neutral">CSV</Badge>}
                        {!p.metricsUpdatedAt && <span>metrics not yet reported</span>}
                        {p.products > 0 && (
                          <span>
                            · {p.products} product{p.products === 1 ? "" : "s"}
                          </span>
                        )}
                        {p.tags.length > 0 && <span>· {p.tags.join(", ")}</span>}
                      </div>
                    </td>
                    <td className="r num">{n(p.reach)}</td>
                    <td className="r num">{n(p.views)}</td>
                    <td className="r num">{n(p.clicks)}</td>
                    <td className="r num">{formatNumber(p.engagements)}</td>
                    <td className="r num">{p.engagementRate === null ? "—" : formatPct(p.engagementRate)}</td>
                    <td className="text-[12px]">
                      {p.campaignId ? (
                        <Link href={`/marketing/campaigns/${p.campaignId}`} className="hover:underline">
                          {p.campaign}
                        </Link>
                      ) : (
                        <span className="text-mist">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
      <Pagination base="/social/posts" params={params} page={data.page} pageSize={data.pageSize} total={data.total} />
      <p className="text-[11.5px] text-mist">Empty cells mean the network does not report that metric for the post; they are not zero. Engagement, views and clicks are not sales.</p>
    </div>
  );
}
