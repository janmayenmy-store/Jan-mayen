"use client";

import {
  AtSign, Boxes, ChevronsLeft, ChevronsRight, ClipboardList, Factory, FileBarChart, Landmark, LayoutDashboard,
  Megaphone, Settings, Shirt, ShoppingBag, Sparkles, TrendingUp, Users, X, type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import type { NavItem } from "@/lib/nav";

const ICONS: Record<string, LucideIcon> = {
  LayoutDashboard, TrendingUp, ShoppingBag, Shirt, Boxes, ClipboardList, Factory, Users, Megaphone, AtSign, Landmark, FileBarChart, Sparkles, Settings,
};

export function Sidebar({ items, mobileOpen, onClose }: { items: NavItem[]; mobileOpen: boolean; onClose: () => void }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    setCollapsed(localStorage.getItem("jm.sidebar") === "collapsed");
  }, []);
  useEffect(() => {
    onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    localStorage.setItem("jm.sidebar", next ? "collapsed" : "expanded");
  };

  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));

  return (
    <>
      <div className={cn("fixed inset-0 z-30 bg-ink/30 lg:hidden", mobileOpen ? "block" : "hidden")} onClick={onClose} aria-hidden />
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex flex-col border-r border-line bg-paper transition-[width,transform] duration-200",
          collapsed ? "lg:w-[64px]" : "lg:w-[232px]",
          "w-[260px]",
          mobileOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0",
        )}
        aria-label="Main navigation"
      >
        <div className="flex h-14 items-center justify-between px-4">
          <Link href="/" className="flex items-center gap-2 overflow-hidden">
            <span className="grid h-7 w-7 shrink-0 place-items-center bg-ink text-[10px] font-semibold tracking-widest text-paper">JM</span>
            <span className={cn("whitespace-nowrap text-[12px] font-semibold tracking-[0.28em] text-ink", collapsed && "lg:hidden")}>JAN MAYEN</span>
          </Link>
          <button className="text-mist hover:text-ink lg:hidden" onClick={onClose} aria-label="Close menu">
            <X size={18} />
          </button>
        </div>
        <nav className="flex-1 overflow-y-auto px-2 py-2">
          {items.map((item) => {
            const Icon = ICONS[item.icon] ?? LayoutDashboard;
            const active = isActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                title={collapsed ? item.label : undefined}
                className={cn(
                  "group mb-0.5 flex items-center gap-3 rounded-[var(--radius-md)] px-2.5 py-2 text-[13px] transition-colors",
                  active ? "bg-ink text-paper" : "text-graphite hover:bg-fog hover:text-ink",
                )}
                aria-current={active ? "page" : undefined}
              >
                <Icon size={16} strokeWidth={1.6} className="shrink-0" />
                <span className={cn("truncate", collapsed && "lg:hidden")}>{item.label}</span>
              </Link>
            );
          })}
        </nav>
        <button
          onClick={toggle}
          className="hidden items-center gap-2 border-t border-line px-4 py-3 text-[12px] text-mist hover:text-ink lg:flex"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}
          <span className={cn(collapsed && "hidden")}>Collapse</span>
        </button>
      </aside>
      <style>{`@media (min-width:1024px){ .jm-main{ padding-left:${collapsed ? 64 : 232}px } }`}</style>
    </>
  );
}
