import { CsvUpload } from "@/components/forms/csv-upload";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { credentialMetadata } from "@/lib/integrations/credentials";
import { socialDataCounts } from "@/lib/services/social-queries";

export const metadata = { title: "Import social data" };

export default async function SocialImportPage() {
  const user = await requireUser("social.view");
  const manage = can(user.role, "social.manage");
  const [counts, creds] = await Promise.all([socialDataCounts(), credentialMetadata()]);

  return (
    <div className="space-y-6">
      <div className="grid gap-6 xl:grid-cols-3">
        <Card>
          <CardHeader title="What comes from where" />
          <CardBody className="space-y-3 text-[12.5px] text-graphite">
            <p>
              <span className="font-semibold text-ink">From Buffer, automatically</span> {creds.buffer ? "(connected)" : "(not connected: needs a Buffer API key in Settings → Integrations)"}: channels, published
              posts, tags and the per-post metrics each network reports to Buffer (reach, views, likes, comments, shares, saves, clicks, engagement rate). Buffer refreshes them about once a day.
            </p>
            <p>
              <span className="font-semibold text-ink">By CSV or by hand:</span> follower counts, which the Buffer API does not provide, and analytics for posts Buffer does not return (older posts, or
              networks not connected to Buffer).
            </p>
            <p>
              <span className="font-semibold text-ink">Never:</span> estimated or sample figures. A metric missing from the file stays empty.
            </p>
            <p className="text-[11.5px] text-mist">
              Now held: {counts.channels} channel{counts.channels === 1 ? "" : "s"}, {counts.posts} post{counts.posts === 1 ? "" : "s"} ({counts.csvPosts} from CSV), {counts.followerSnapshots} follower count
              {counts.followerSnapshots === 1 ? "" : "s"}.
            </p>
          </CardBody>
        </Card>

        <Card className="xl:col-span-2">
          <CardHeader title="Follower counts CSV" description="One row per channel and date" />
          <CardBody className="space-y-4">
            <div className="rounded-[12px] bg-fog px-3.5 py-2.5 font-mono text-[11.5px] leading-relaxed text-graphite">
              channel,network,date,followers
              <br />
              janmayen.my,instagram,2026-12-01,12840
              <br />
              JAN MAYEN,facebook,2026-12-01,5310
            </div>
            <p className="text-[11.5px] text-mist">
              Accepted headings: channel (or profile, account, page), network (or platform, service), date, followers (or follower count, audience, fans). Dates as YYYY-MM-DD, DD/MM/YYYY or 1 Dec 2026.
              A channel is matched by network and name; an unknown one is added. The same channel and date again replaces the count.
            </p>
            {manage ? <CsvUpload url="/api/social/import" extra={{ kind: "followers" }} submitLabel="Import follower counts" /> : <p className="text-[12.5px] text-mist">Importing needs the social media management permission.</p>}
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHeader title="Post analytics CSV" description="For example an analytics export from Buffer or from the network itself" />
        <CardBody className="space-y-4">
          <div className="rounded-[12px] bg-fog px-3.5 py-2.5 font-mono text-[11.5px] leading-relaxed text-graphite">
            date,network,channel,text,link,reach,impressions,views,likes,comments,shares,saves,clicks,engagement rate
            <br />
            2026-11-28,instagram,janmayen.my,&quot;New knitwear drop&quot;,https://www.instagram.com/p/…,8200,9900,,640,41,12,88,57,4.2%
          </div>
          <p className="text-[11.5px] text-mist">
            Needs a date and a network or channel column; every metric column is optional. A row whose link matches a post already synced from Buffer only fills the metrics the file provides and never
            blanks out Buffer&apos;s values; other rows are added as CSV posts, and importing the same file again updates them instead of duplicating. Engagement rate is read as a percentage (4.2 or 4.2%)
            unless it is a fraction below 1 without a % sign.
          </p>
          {counts.posts > 0 && <Notice tone="info">Imported clicks and views are stored as engagement only. They never count as sales.</Notice>}
          {manage ? <CsvUpload url="/api/social/import" extra={{ kind: "posts" }} submitLabel="Import post analytics" /> : <p className="text-[12.5px] text-mist">Importing needs the social media management permission.</p>}
        </CardBody>
      </Card>
    </div>
  );
}
