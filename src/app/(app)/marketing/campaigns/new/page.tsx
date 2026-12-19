import Link from "next/link";
import { EntityForm } from "@/components/forms/entity-form";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { localDate } from "@/lib/dates";
import { bufferTagOptions } from "@/lib/services/marketing";
import { campaignFields } from "../campaign-fields";

export const metadata = { title: "New campaign" };

export default async function NewCampaignPage() {
  await requireUser("marketing.manage");
  const tags = await bufferTagOptions();
  return (
    <div className="space-y-6">
      <Link href="/marketing/campaigns" className="text-[12.5px] text-mist hover:text-ink">
        ← Campaigns
      </Link>
      <Notice title="How sales are linked to a campaign">
        Only orders that carry the campaign&apos;s UTM campaign value (from a tagged link) or used one of its discount codes count as campaign sales. Set at least one, or the campaign will show spend and
        engagement but no sales. Ad spend is linked from Accounting → Expenses.
      </Notice>
      <Card>
        <CardHeader title="New campaign" description="Nothing is created in Shopify or Buffer. Create discount codes in Shopify and tags in Buffer as usual, then enter them here." />
        <CardBody>
          <EntityForm url="/api/marketing/campaigns" redirectTemplate="/marketing/campaigns/{id}" submitLabel="Create campaign" initial={{ status: "planned", startDate: localDate() }} fields={campaignFields(tags)} />
        </CardBody>
      </Card>
    </div>
  );
}
