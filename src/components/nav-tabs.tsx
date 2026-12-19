"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";

/** Section tabs for a module's sub-pages; the active tab follows the URL. */
export function NavTabs({ tabs }: { tabs: { href: string; label: string; exact?: boolean }[] }) {
  const path = usePathname();
  const active = [...tabs].sort((a, b) => b.href.length - a.href.length).find((t) => (t.exact ? path === t.href : path === t.href || path.startsWith(`${t.href}/`)));
  return (
    <nav className="no-print mb-5 flex gap-5 overflow-x-auto border-b border-line" aria-label="Section">
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={active?.href === t.href ? "page" : undefined}
          className={cn("-mb-px whitespace-nowrap border-b-2 pb-2.5 text-[13px] transition-colors", active?.href === t.href ? "border-ink text-ink" : "border-transparent text-mist hover:text-ink")}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
