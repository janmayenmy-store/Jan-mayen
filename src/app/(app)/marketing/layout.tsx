import { NavTabs } from "@/components/nav-tabs";
import { PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";

const TABS = [
  { href: "/marketing", label: "Overview", exact: true },
  { href: "/marketing/campaigns", label: "Campaigns" },
  { href: "/marketing/attribution", label: "Sources & codes" },
];

export default async function MarketingLayout({ children }: { children: React.ReactNode }) {
  await requireUser("marketing.view");
  return (
    <>
      <PageHeader
        title="Marketing"
        description="Spend from the ledger and campaign-linked expenses; sales attributed only through UTM campaign values and discount codes on Shopify orders. Clicks and engagement are never counted as sales."
      />
      <NavTabs tabs={TABS} />
      {children}
    </>
  );
}
