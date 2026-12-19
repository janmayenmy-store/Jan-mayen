"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import { tabActive, tabClass, tabIdle } from "@/components/ui";

/** Section tabs for a module's sub-pages; the active tab follows the URL. */
export function NavTabs({ tabs }: { tabs: { href: string; label: string; exact?: boolean }[] }) {
  const path = usePathname();
  const active = [...tabs].sort((a, b) => b.href.length - a.href.length).find((t) => (t.exact ? path === t.href : path === t.href || path.startsWith(`${t.href}/`)));
  return (
    <nav className="no-print mb-6 flex gap-7 overflow-x-auto shadow-[inset_0_-1px_0_var(--color-line)]" aria-label="Section">
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={active?.href === t.href ? "page" : undefined}
          className={cn(tabClass, active?.href === t.href ? tabActive : tabIdle)}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
