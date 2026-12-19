"use client";

import { Bell, CircleAlert, CircleCheck, LogOut, Menu, RefreshCw, UserRound } from "lucide-react";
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
  const [openPanel, setOpenPanel] = useState<"notes" | "user" | null>(null);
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
      <Sidebar items={nav} mobileOpen={mobileOpen} onClose={() => setMobileOpen(false)} />
      <div className="jm-main transition-[padding] duration-200">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-snow/90 px-4 backdrop-blur sm:px-6">
          <button className="text-graphite hover:text-ink lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
            <Menu size={20} />
          </button>
          <div className="flex-1" />
          {status && (
            <Link
              href="/settings/sync"
              className={cn("hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] sm:flex", syncOk ? "border-line text-graphite" : "border-negative/30 bg-negative-bg text-negative")}
              title="Synchronisation status"
            >
              {syncOk ? <CircleCheck size={13} /> : <CircleAlert size={13} />}
              {status.shopify.configured ? `Shopify ${ago(status.shopify.lastSuccessAt)}` : "Shopify not connected"}
              <span className="text-line">|</span>
              {status.buffer.configured ? `Buffer ${ago(status.buffer.lastSuccessAt)}` : "Buffer not connected"}
            </Link>
          )}
          <div className="relative flex items-center gap-1" ref={panelRef}>
            <button className="relative rounded-md p-2 text-graphite hover:bg-fog hover:text-ink" onClick={() => setOpenPanel(openPanel === "notes" ? null : "notes")} aria-label="Notifications">
              <Bell size={18} strokeWidth={1.6} />
              {notes.unread > 0 && <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-ink px-1 text-[9px] text-paper">{notes.unread > 9 ? "9+" : notes.unread}</span>}
            </button>
            <button className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[12.5px] text-graphite hover:bg-fog hover:text-ink" onClick={() => setOpenPanel(openPanel === "user" ? null : "user")}>
              <UserRound size={17} strokeWidth={1.6} />
              <span className="hidden max-w-[140px] truncate sm:inline">{user.name}</span>
            </button>
            {openPanel === "notes" && (
              <div className="absolute right-0 top-11 w-[340px] rounded-lg border border-line bg-paper shadow-lg">
                <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
                  <span className="text-[13px] font-medium">Notifications</span>
                  <button className="text-[11.5px] text-mist hover:text-ink" onClick={markAllRead}>
                    Mark all read
                  </button>
                </div>
                <ul className="max-h-[380px] overflow-y-auto">
                  {notes.items.length === 0 && <li className="px-4 py-8 text-center text-[12px] text-mist">You are all caught up.</li>}
                  {notes.items.map((n) => (
                    <li key={n.id} className={cn("border-b border-line px-4 py-2.5 text-[12.5px] last:border-0", !n.read && "bg-fog")}>
                      {n.href ? (
                        <Link href={n.href} onClick={close} className="font-medium text-ink hover:underline">
                          {n.title}
                        </Link>
                      ) : (
                        <span className="font-medium text-ink">{n.title}</span>
                      )}
                      {n.body && <p className="mt-0.5 text-graphite">{n.body}</p>}
                      <p className="mt-0.5 text-[11px] text-mist">{ago(n.createdAt)}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {openPanel === "user" && (
              <div className="absolute right-0 top-11 w-[240px] rounded-lg border border-line bg-paper p-1 shadow-lg">
                <div className="px-3 py-2.5">
                  <div className="truncate text-[13px] font-medium">{user.name}</div>
                  <div className="truncate text-[11.5px] text-mist">{user.email}</div>
                  <div className="mt-1 text-[11px] text-graphite">{user.roleLabel}</div>
                </div>
                <Link href="/account/password" onClick={close} className="flex items-center gap-2 rounded-md px-3 py-2 text-[12.5px] text-graphite hover:bg-fog hover:text-ink">
                  <RefreshCw size={14} /> Change password
                </Link>
                <button onClick={signOut} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-[12.5px] text-graphite hover:bg-fog hover:text-ink">
                  <LogOut size={14} /> Sign out
                </button>
              </div>
            )}
          </div>
        </header>
        <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
