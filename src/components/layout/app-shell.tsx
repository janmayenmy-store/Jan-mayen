"use client";

import { Bell, CircleAlert, CircleCheck, CircleDashed, Menu } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/client-api";
import { cn } from "@/lib/cn";
import type { NavItem } from "@/lib/nav";
import { Sidebar } from "./sidebar";

type Status = { shopify: { configured: boolean; lastSuccessAt: string | null; openErrors: number }; buffer: { configured: boolean; lastSuccessAt: string | null; openErrors: number } };
type Notification = { id: number; title: string; body: string | null; severity: string; createdAt: string; read: boolean; href: string | null };

function useOutside(ref: React.RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && close();
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [ref, close]);
}

function ago(iso: string | null) {
  if (!iso) return "never";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function AppShell({ user, nav, children }: { user: { name: string; email: string; roleLabel: string }; nav: NavItem[]; children: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [notes, setNotes] = useState<{ items: Notification[]; unread: number }>({ items: [], unread: 0 });
  const [openPanel, setOpenPanel] = useState<"notes" | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const close = useCallback(() => setOpenPanel(null), []);
  useOutside(panelRef, close);

  const refresh = useCallback(async () => {
    try {
      const [s, n] = await Promise.all([api<Status>("/api/system/status"), api<{ items: Notification[]; unread: number }>("/api/notifications")]);
      setStatus(s);
      setNotes(n);
    } catch {
      /* signed out or offline — the next page load will redirect */
    }
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 30_000); // near-real-time order notifications
    return () => clearInterval(t);
  }, [refresh]);

  const markAllRead = async () => {
    await api("/api/notifications", { method: "POST", body: { all: true } });
    refresh();
  };

  const signOut = async () => {
    await api("/api/auth/logout", { method: "POST", body: {} });
    router.push("/login");
    router.refresh();
  };

  const syncOk = status && (!status.shopify.configured || status.shopify.openErrors === 0) && (!status.buffer.configured || status.buffer.openErrors === 0);

  return (
    <div className="min-h-screen">
      <Sidebar items={nav} user={user} mobileOpen={mobileOpen} onClose={() => setMobileOpen(false)} onSignOut={signOut} />
      <div className="jm-main transition-[padding] duration-200">
        <header className="no-print sticky top-0 z-20 flex h-[72px] items-center gap-3 bg-snow/85 px-4 backdrop-blur-md sm:px-6 lg:px-10">
          <button className="grid h-10 w-10 place-items-center rounded-full bg-paper text-ink lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
            <Menu size={18} />
          </button>
          <Link href="/" className="text-[12px] font-bold tracking-[0.24em] text-ink lg:hidden">
            JAN MAYEN
          </Link>
          <div className="flex-1" />
          {status && (
            <Link
              href="/settings/sync"
              className={cn(
                "hidden h-10 items-center gap-2 rounded-full px-4 text-[12px] font-medium transition-colors sm:flex",
                syncOk ? "bg-paper text-graphite hover:text-ink" : "bg-negative-bg text-negative",
              )}
              title="Synchronisation status"
            >
              {!syncOk ? (
                <CircleAlert size={15} />
              ) : status.shopify.configured || status.buffer.configured ? (
                <CircleCheck size={15} className="text-positive" />
              ) : (
                <CircleDashed size={15} className="text-mist" />
              )}
              {status.shopify.configured ? `Shopify ${ago(status.shopify.lastSuccessAt)}` : "Shopify not connected"}
              <span className="h-3.5 w-px bg-line" aria-hidden />
              {status.buffer.configured ? `Buffer ${ago(status.buffer.lastSuccessAt)}` : "Buffer not connected"}
            </Link>
          )}
          <div className="relative" ref={panelRef}>
            <button
              className="relative grid h-10 w-10 place-items-center rounded-full bg-paper text-ink transition-colors hover:bg-white"
              onClick={() => setOpenPanel(openPanel === "notes" ? null : "notes")}
              aria-label={notes.unread ? `Notifications, ${notes.unread} unread` : "Notifications"}
              aria-expanded={openPanel === "notes"}
            >
              <Bell size={18} strokeWidth={1.75} />
              {notes.unread > 0 && (
                <span className="absolute -right-0.5 -top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent px-1 text-[10px] font-bold text-white ring-2 ring-snow">
                  {notes.unread > 9 ? "9+" : notes.unread}
                </span>
              )}
            </button>
            {openPanel === "notes" && (
              <div className="absolute right-0 top-12 w-[min(360px,calc(100vw-2rem))] overflow-hidden rounded-[22px] bg-white shadow-[0_20px_50px_-12px_rgb(22_22_29/0.25)]">
                <div className="flex items-center justify-between px-5 pb-2 pt-4">
                  <span className="text-[15px] font-semibold">Notifications</span>
                  <button className="text-[12px] font-medium text-mist hover:text-ink" onClick={markAllRead}>
                    Mark all read
                  </button>
                </div>
                <ul className="max-h-[400px] overflow-y-auto px-2 pb-2">
                  {notes.items.length === 0 && <li className="px-4 py-8 text-center text-[12.5px] text-mist">You are all caught up.</li>}
                  {notes.items.map((n) => (
                    <li key={n.id} className={cn("flex gap-3 rounded-[16px] px-3 py-2.5 text-[12.5px]", !n.read && "bg-blush-soft")}>
                      <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.read ? "bg-line" : "bg-accent")} aria-hidden />
                      <div className="min-w-0">
                        {n.href ? (
                          <Link href={n.href} onClick={close} className="font-semibold text-ink hover:underline">
                            {n.title}
                          </Link>
                        ) : (
                          <span className="font-semibold text-ink">{n.title}</span>
                        )}
                        {n.body && <p className="mt-0.5 text-graphite">{n.body}</p>}
                        <p className="mt-0.5 text-[11px] text-mist">{ago(n.createdAt)}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </header>
        <main className="mx-auto max-w-[1440px] px-4 pb-12 pt-3 sm:px-6 lg:px-10">{children}</main>
      </div>
    </div>
  );
}
