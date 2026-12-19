import { PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";

export default async function OverviewPage() {
  const user = await requireUser("dashboard.view");
  return <PageHeader title="Overview" description={`Signed in as ${user.name}`} />;
}
