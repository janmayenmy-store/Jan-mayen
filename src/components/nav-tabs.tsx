"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { cn } from "@/lib/cn";
import { tabActive, tabClass, tabIdle } from "@/components/ui";

/** Section tabs for a module's sub-pages; the active tab follows the URL and is scrolled into view when the row overflows. */
export function NavTabs({ tabs }: { tabs: { href: string; label: string; exact?: boolean }[] }) {
  const path = usePathname();
  const ref = useRef<HTMLElement>(null);
  const active = [...tabs].sort((a, b) => b.href.length - a.href.length).find((t) => (t.exact ? path === t.href : path === t.href || path.startsWith(`${t.href}/`)));
  useEffect(() => {
    const nav = ref.current;
    const el = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !el) return;
    const n = nav.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    // Only the row scrolls, never the page.
    if (r.right > n.right) nav.scrollLeft += r.right - n.right + 24;
    else if (r.left < n.left) nav.scrollLeft -= n.left - r.left + 24;
  }, [active?.href]);
  return (
    <nav ref={ref} className="no-print mb-6 flex gap-7 overflow-x-auto shadow-[inset_0_-1px_0_var(--color-line)]" aria-label="Section">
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

type Tab = { href: string; label: string; exact?: boolean };
export type TabGroup = { label: string; tabs: Tab[] };

/**
 * Two-row section menu for modules with many pages: the groups on the first row, the pages of the current group on
 * the second. Both rows wrap rather than scroll, so every group and every page of the open group stays in view.
 */
export function GroupedNavTabs({ groups }: { groups: TabGroup[] }) {
  const path = usePathname();
  const all = groups.flatMap((g) => g.tabs.map((t) => ({ ...t, group: g.label })));
  const active = [...all].sort((a, b) => b.href.length - a.href.length).find((t) => (t.exact ? path === t.href : path === t.href || path.startsWith(`${t.href}/`)));
  const open = groups.find((g) => g.label === active?.group) ?? groups[0];
  return (
    <div className="no-print mb-6">
      <nav className="flex flex-wrap gap-x-7 gap-y-2 shadow-[inset_0_-1px_0_var(--color-line)]" aria-label="Section">
        {groups.map((g) => (
          <Link key={g.label} href={g.tabs[0].href} aria-current={g === open ? "true" : undefined} className={cn(tabClass, g === open ? tabActive : tabIdle)}>
            {g.label}
          </Link>
        ))}
      </nav>
      {open.tabs.length > 1 && (
        <nav className="mt-3 flex flex-wrap gap-1.5" aria-label={open.label}>
          {open.tabs.map((t) => (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active?.href === t.href ? "page" : undefined}
              className={cn(
                "whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13px] transition-colors",
                active?.href === t.href ? "bg-ink font-semibold text-white" : "font-medium text-graphite hover:bg-black/5 hover:text-ink",
              )}
            >
              {t.label}
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
}
