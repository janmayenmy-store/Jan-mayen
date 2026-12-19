import Link from "next/link";
import { notFound } from "next/navigation";
import { EntityForm } from "@/components/forms/entity-form";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { bufferTagOptions, getCampaign } from "@/lib/services/marketing";
import { campaignFields } from "../../campaign-fields";

export const metadata = { title: "Edit campaign" };

export default async function EditCampaignPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser("marketing.manage");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [c, tags] = await Promise.all([getCampaign(id), bufferTagOptions()]);
  if (!c) notFound();
  // Keep tags chosen earlier selectable even if no synced post carries them any more.
  const options = [...tags, ...c.bufferTagIds.filter((t) => !tags.some((o) => o.value === t)).map((t) => ({ value: t, label: `${t} (no synced posts)` }))];
  return (
    <div className="space-y-6">
      <Link href={`/marketing/campaigns/${id}`} className="text-[12.5px] text-mist hover:text-ink">
        ← {c.name}
      </Link>
      <Card>
        <CardHeader title={`Edit ${c.name}`} description="Changing the UTM value, discount codes or dates changes which orders are attributed, for past figures too." />
        <CardBody>
          <EntityForm
            url={`/api/marketing/campaigns/${id}`}
            method="PATCH"
            redirectTemplate={`/marketing/campaigns/${id}`}
            submitLabel="Save campaign"
            initial={{ ...c, budget: Number(c.budget) || "" }}
            fields={campaignFields(options)}
          />
        </CardBody>
      </Card>
    </div>
  );
}
