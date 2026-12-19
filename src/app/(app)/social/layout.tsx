import { NavTabs } from "@/components/nav-tabs";
import { PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";

const TABS = [
  { href: "/social", label: "Overview", exact: true },
  { href: "/social/posts", label: "Posts" },
  { href: "/social/followers", label: "Followers" },
  { href: "/social/import", label: "Import" },
];

export default async function SocialLayout({ children }: { children: React.ReactNode }) {
  await requireUser("social.view");
  return (
    <>
      <PageHeader
        title="Social Media Analytics"
        description="Post performance synced read-only from Buffer, plus follower counts and metrics imported by CSV where the Buffer API does not provide them. Engagement is not sales."
      />
      <NavTabs tabs={TABS} />
      {children}
    </>
  );
}
