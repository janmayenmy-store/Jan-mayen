"use client";

import { ArrowUp, Database, MessageSquarePlus, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui";
import { api, ApiError } from "@/lib/client-api";
import { cn } from "@/lib/cn";

type ToolCall = { name: string; input: Record<string, unknown>; ok: boolean; error?: string; period?: { start: string; end: string } | null; sources?: string[]; ms: number };
type Msg = { id: string; role: "user" | "assistant"; text: string; toolCalls?: ToolCall[] | null; pending?: boolean; status?: string; error?: boolean };
type Conv = { id: string; title: string; updatedAt: string };

const SUGGESTIONS = [
  "How did sales this month compare with last month?",
  "Which products sold best in the last 30 days, and what were their margins?",
  "Which variants are low on stock or haven't sold in 90 days?",
  "Which social channel drove the most attributed orders last month?",
  "Show the management P&L for last month.",
  "Berapakah jualan bersih minggu lepas mengikut saiz?",
];

const TOOL_NAMES: Record<string, string> = {
  get_sales_summary: "Sales summary",
  get_sales_trend: "Sales trend",
  get_sales_breakdown: "Sales breakdown",
  get_financial_statement: "Financial statement",
  get_inventory_status: "Inventory",
  get_product_insights: "Product insights",
  get_customer_metrics: "Customer metrics",
  get_social_performance: "Social performance",
  get_campaign_performance: "Campaigns",
  get_data_freshness: "Data freshness",
  find_orders: "Orders",
};

function Sources({ calls }: { calls: ToolCall[] }) {
  const [open, setOpen] = useState(false);
  if (!calls.length) return <div className="mt-3 text-[11.5px] text-mist">No ERP data was read for this answer.</div>;
  const sources = [...new Set(calls.flatMap((c) => c.sources ?? []))];
  return (
    <div className="mt-3 border-t border-line pt-2">
      <button type="button" onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1.5 text-[11.5px] text-graphite hover:text-ink" aria-expanded={open}>
        <Database size={12} aria-hidden />
        {calls.length} data {calls.length === 1 ? "query" : "queries"} · {sources.slice(0, 3).join(", ")}
        {sources.length > 3 ? ` +${sources.length - 3}` : ""}
      </button>
      {open && (
        <ul className="mt-2 space-y-1.5 text-[11.5px] text-graphite">
          {calls.map((c, i) => {
            const args = Object.entries(c.input ?? {})
              .filter(([k]) => k !== "start" && k !== "end")
              .map(([k, v]) => `${k}: ${String(v)}`)
              .join(", ");
            return (
              <li key={i} className="rounded-[12px] bg-fog px-3 py-2">
                <span className={cn("font-medium", c.ok ? "text-ink" : "text-negative")}>{TOOL_NAMES[c.name] ?? c.name}</span>
                {c.period && <span> · {c.period.start === c.period.end ? c.period.start : `${c.period.start} to ${c.period.end}`}</span>}
                {args && <span> · {args}</span>}
                {c.sources?.length ? <div className="text-mist">Sources: {c.sources.join(", ")}</div> : null}
                {!c.ok && c.error && <div className="text-negative">{c.error}</div>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function AssistantChat({ ready, initialConversations }: { ready: boolean; initialConversations: Conv[] }) {
  const [conversations, setConversations] = useState(initialConversations);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  const open = useCallback(async (id: string) => {
    abortRef.current?.abort();
    setActiveId(id);
    setLoadError(null);
    try {
      const conv = await api<{ messages: Msg[] }>(`/api/assistant/conversations/${id}`);
      setMessages(conv.messages);
    } catch (err) {
      setMessages([]);
      setLoadError(err instanceof ApiError ? err.message : "Could not load the conversation.");
    }
  }, []);

  const startNew = () => {
    abortRef.current?.abort();
    setActiveId(null);
    setMessages([]);
    setLoadError(null);
    inputRef.current?.focus();
  };

  const remove = async (id: string) => {
    if (!confirm("Delete this conversation?")) return;
    await api(`/api/assistant/conversations/${id}`, { method: "DELETE" });
    setConversations((cs) => cs.filter((c) => c.id !== id));
    if (activeId === id) startNew();
  };

  const send = async (text: string) => {
    const question = text.trim();
    if (!question || busy || !ready) return;
    setInput("");
    setBusy(true);
    const tempId = `pending-${Date.now()}`;
    setMessages((m) => [...m, { id: `${tempId}-q`, role: "user", text: question }, { id: tempId, role: "assistant", text: "", pending: true, status: "Thinking" }]);
    const patch = (p: Partial<Msg>) => setMessages((m) => m.map((x) => (x.id === tempId ? { ...x, ...p } : x)));
    const controller = new AbortController();
    abortRef.current = controller;
    let streamed = "";
    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: activeId, message: question }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? `Request failed (${res.status})`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const e = JSON.parse(line);
          if (e.type === "status") patch({ status: e.text });
          else if (e.type === "tool") streamed = "";
          else if (e.type === "text") {
            streamed += e.delta;
            patch({ text: streamed });
          } else if (e.type === "done") {
            patch({ id: e.messageId, text: e.notice ? `${e.text}\n\n_${e.notice}_` : e.text, toolCalls: e.toolCalls, pending: false, status: undefined });
            if (!activeId) setActiveId(e.conversationId);
            setConversations((cs) => {
              const existing = cs.find((c) => c.id === e.conversationId);
              const updated = { id: e.conversationId, title: existing?.title ?? (question.length > 80 ? `${question.slice(0, 77)}…` : question), updatedAt: new Date().toISOString() };
              return [updated, ...cs.filter((c) => c.id !== e.conversationId)];
            });
          } else if (e.type === "error") {
            patch({ text: e.message, error: true, pending: false, status: undefined });
          }
        }
      }
    } catch (err) {
      const aborted = controller.signal.aborted;
      patch({ text: aborted ? "Stopped." : err instanceof Error ? err.message : "Something went wrong.", error: !aborted, pending: false, status: undefined });
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
      <aside className="order-2 lg:order-1">
        <Button variant="secondary" className="mb-3 w-full" onClick={startNew}>
          <MessageSquarePlus size={14} aria-hidden /> New conversation
        </Button>
        <div className="mb-2 px-1 text-[12.5px] font-semibold text-mist">History</div>
        {conversations.length === 0 ? (
          <p className="px-1 text-[12px] text-mist">No conversations yet.</p>
        ) : (
          <ul className="max-h-[50vh] space-y-0.5 overflow-y-auto lg:max-h-[calc(100vh-280px)]">
            {conversations.map((c) => (
              <li key={c.id} className={cn("group flex items-center rounded-full", activeId === c.id ? "bg-white" : "hover:bg-paper")}>
                <button type="button" onClick={() => open(c.id)} className="min-w-0 flex-1 truncate px-3.5 py-2 text-left text-[12.5px] font-medium text-ink" title={c.title}>
                  {c.title}
                </button>
                <button type="button" onClick={() => remove(c.id)} className="mr-1.5 rounded-full p-1.5 text-mist opacity-0 hover:text-negative group-hover:opacity-100 focus:opacity-100" aria-label={`Delete conversation ${c.title}`}>
                  <Trash2 size={13} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <section className="order-1 flex min-h-[60vh] flex-col overflow-hidden rounded-[var(--radius-xl)] bg-paper lg:order-2">
        <div className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-6" aria-live="polite">
          {loadError && <p className="text-[13px] text-negative">{loadError}</p>}
          {messages.length === 0 && !loadError && (
            <div className="mx-auto max-w-xl py-8 text-center">
              <p className="text-[13px] text-graphite">Ask about your business. For example:</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" disabled={!ready} onClick={() => send(s)} className="rounded-full bg-white px-3.5 py-2 text-[12.5px] font-medium text-graphite transition-colors hover:bg-ink hover:text-white disabled:opacity-50">
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="flex justify-end">
                <div className="max-w-[85%] whitespace-pre-wrap rounded-[22px] rounded-br-[8px] bg-ink px-4 py-3 text-[13.5px] text-white">{m.text}</div>
              </div>
            ) : (
              <div key={m.id} className="max-w-full rounded-[22px] rounded-tl-[8px] bg-white px-5 py-4">
                {m.error ? (
                  <p className="text-[13px] text-negative">{m.text}</p>
                ) : m.text ? (
                  <Markdown text={m.text} />
                ) : null}
                {m.pending && (
                  <div className="mt-2 inline-flex items-center gap-2 text-[12px] text-mist">
                    <span className="jm-gradient h-2 w-2 animate-pulse rounded-full" aria-hidden />
                    {m.status ?? "Working"}…
                  </div>
                )}
                {!m.pending && !m.error && m.toolCalls && <Sources calls={m.toolCalls} />}
              </div>
            ),
          )}
          <div ref={endRef} />
        </div>
        <form
          className="p-3 sm:p-4"
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          <div className="flex items-end gap-2">
            <label htmlFor="assistant-input" className="sr-only">
              Question
            </label>
            <textarea
              id="assistant-input"
              ref={inputRef}
              value={input}
              disabled={!ready}
              maxLength={4000}
              rows={1}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send(input);
                }
              }}
              placeholder={ready ? "Ask a question (Enter to send, Shift+Enter for a new line)" : "The assistant is not configured"}
              className="jm-input max-h-40 min-h-[40px] flex-1 resize-y"
            />
            {busy ? (
              <Button type="button" variant="secondary" className="w-10 px-0" onClick={() => abortRef.current?.abort()} aria-label="Stop">
                <Square size={14} aria-hidden />
              </Button>
            ) : (
              <Button type="submit" variant="primary" className="w-10 px-0" disabled={!ready || !input.trim()} aria-label="Send">
                <ArrowUp size={15} aria-hidden />
              </Button>
            )}
          </div>
          <p className="mt-1.5 px-1 text-[11px] text-mist">Answers are generated by AI from ERP data and can be wrong. Check important figures in the reports before acting on them.</p>
        </form>
      </section>
    </div>
  );
}
