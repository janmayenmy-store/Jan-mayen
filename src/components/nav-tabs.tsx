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
