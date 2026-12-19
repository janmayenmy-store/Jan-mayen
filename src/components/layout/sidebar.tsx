"use client";

import {
  AtSign, Boxes, ChevronsLeft, ChevronsRight, ClipboardList, Factory, FileBarChart, IdCard, Landmark, LayoutDashboard, LogOut,
  Megaphone, Settings, Shirt, ShoppingBag, Sparkles, TrendingUp, UserRound, Users, X, type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import type { NavItem } from "@/lib/nav";

const ICONS: Record<string, LucideIcon> = {
  LayoutDashboard, TrendingUp, ShoppingBag, Shirt, Boxes, ClipboardList, Factory, Users, Megaphone, AtSign, Landmark, IdCard, FileBarChart, Sparkles, UserRound, Settings,
};

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("") || "?";

export function Sidebar({
  items,
  user,
  mobileOpen,
  onClose,
  onSignOut,
}: {
  items: NavItem[];
  user: { name: string; roleLabel: string };
  mobileOpen: boolean;
  onClose: () => void;
  onSignOut: () => void;
}) {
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
  const hideWhenCollapsed = collapsed && "lg:hidden";

  return (
    <>
      <div className={cn("fixed inset-0 z-30 bg-ink/40 lg:hidden", mobileOpen ? "block" : "hidden")} onClick={onClose} aria-hidden />
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex flex-col bg-night transition-[width,transform] duration-200",
          collapsed ? "lg:w-[92px]" : "lg:w-[248px]",
          "w-[272px]",
          mobileOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0",
        )}
        aria-label="Main navigation"
      >
        <div className={cn("flex h-20 shrink-0 items-center justify-between px-6", collapsed && "lg:justify-center lg:px-0")}>
          <Link href="/" className="flex items-center gap-3 overflow-hidden" aria-label="JAN MAYEN overview">
            <span className="jm-gradient grid h-10 w-10 shrink-0 place-items-center rounded-[14px] text-[12px] font-extrabold tracking-wider text-white">JM</span>
            <span className={cn("whitespace-nowrap text-[13px] font-bold tracking-[0.24em] text-white", hideWhenCollapsed)}>JAN MAYEN</span>
          </Link>
          <button className="grid h-9 w-9 place-items-center rounded-full text-night-text hover:bg-night-soft hover:text-white lg:hidden" onClick={onClose} aria-label="Close menu">
            <X size={18} />
          </button>
        </div>

        {/* On large screens the nav overhangs the rail by 12px so the active pill can break its edge. */}
        <nav className="jm-scroll-hidden flex-1 overflow-y-auto px-4 py-2 lg:-mr-3 lg:pr-0">
          {items.map((item) => {
            const Icon = ICONS[item.icon] ?? LayoutDashboard;
            const active = isActive(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                title={collapsed ? item.label : undefined}
                className={cn(
                  "mb-1 flex h-11 items-center gap-3 rounded-full px-[14px] text-[13.5px] font-medium transition-colors",
                  active ? "bg-pill text-white lg:mr-0" : "text-night-text hover:bg-night-soft hover:text-white lg:mr-7",
                )}
                aria-current={active ? "page" : undefined}
              >
                <Icon size={20} strokeWidth={1.75} className="shrink-0" />
                <span className={cn("truncate", hideWhenCollapsed)}>{item.label}</span>
                {active && <span className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-white" aria-hidden />}
              </Link>
            );
          })}
        </nav>

        <div className="shrink-0 space-y-2 border-t border-white/5 p-4">
          <Link
            href="/account/password"
            className={cn("flex items-center gap-3 rounded-[18px] p-1.5 hover:bg-night-soft", collapsed && "lg:justify-center")}
            title="Account and password"
          >
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[14px] bg-blush text-[13px] font-bold text-ink ring-2 ring-white/15">{initials(user.name)}</span>
            <span className={cn("min-w-0", hideWhenCollapsed)}>
              <span className="block truncate text-[13px] font-semibold text-white">{user.name}</span>
              <span className="block truncate text-[11.5px] text-night-text">{user.roleLabel}</span>
            </span>
          </Link>
          <div className={cn("flex items-center gap-1", collapsed && "lg:flex-col")}>
            <button
              onClick={onSignOut}
              className="grid h-10 w-10 place-items-center rounded-full text-night-text hover:bg-night-soft hover:text-white"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut size={18} strokeWidth={1.75} />
            </button>
            <div className="flex-1" />
            <button
              onClick={toggle}
              className="hidden h-10 w-10 place-items-center rounded-full text-night-text hover:bg-night-soft hover:text-white lg:grid"
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            >
              {collapsed ? <ChevronsRight size={18} /> : <ChevronsLeft size={18} />}
            </button>
          </div>
        </div>
      </aside>
      <style>{`@media (min-width:1024px){ .jm-main{ padding-left:${collapsed ? 92 : 248}px } }`}</style>
    </>
  );
}
