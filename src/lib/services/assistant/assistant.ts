/**
 * AI business assistant: a manual tool-use loop over the Messages API. The loop is run here (not by a
 * hosted agent) so every tool call is permission-checked against the signed-in user's role and stored
 * with the conversation, which keeps each answer traceable to the ERP records it read.
 *
 * Conversation history is append-only: each stored turn keeps the exact content blocks the API returned
 * (thinking blocks included), and the next request replays them unchanged.
 */
import type * as M from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { AnthropicBeta } from "@anthropic-ai/sdk/resources/beta/beta";
import { and, asc, desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Role } from "@/lib/db/schema";
import { getCredentials } from "@/lib/integrations/credentials";
import { getSettings } from "@/lib/settings";
import { BUSINESS_TZ, localDate } from "@/lib/dates";
import { ROLES } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { runTool, toolsFor } from "./tools";

type ContentBlock = M.BetaContentBlock;
type MessageParam = M.BetaMessageParam;
type ToolResult = M.BetaToolResultBlockParam;

export class AssistantError extends DomainError {}

const MAX_TOOL_ROUNDS = 10;
const MAX_TOOL_RESULT_CHARS = 80_000;
const MAX_TOKENS = 16_000;
const BETAS: AnthropicBeta[] = ["server-side-fallback-2026-07-01", "thinking-binding-controls-2026-08-01"];

export type ToolCallRecord = { name: string; input: unknown; ok: boolean; error?: string; period?: unknown; sources?: string[]; ms: number };
export type AssistantEvent =
  | { type: "status"; text: string }
  | { type: "text"; delta: string }
  | { type: "tool"; name: string; input: unknown }
  | { type: "done"; conversationId: string; messageId: string; text: string; toolCalls: ToolCallRecord[]; model: string; notice?: string }
  | { type: "error"; message: string };

const TOOL_LABELS: Record<string, string> = {
  get_sales_summary: "Reading sales totals",
  get_sales_trend: "Reading the sales trend",
  get_sales_breakdown: "Breaking down sales",
  get_financial_statement: "Reading the management ledger",
  get_inventory_status: "Checking inventory",
  get_product_insights: "Reviewing product performance",
  get_customer_metrics: "Reading customer metrics",
  get_social_performance: "Reading social media performance",
  get_campaign_performance: "Reading campaign performance",
  get_data_freshness: "Checking when data was last synced",
  find_orders: "Looking up orders",
};

async function systemPrompt(role: Role) {
  const company = await getSettings("company");
  const roleLabel = ROLES.find((r) => r.id === role)?.label ?? role;
  return `You are the business intelligence assistant inside the ERP of ${company.legalName} (brand ${company.brandName}), a Malaysian fashion and apparel business that sells online through Shopify and markets through social media scheduled with Buffer. You help the team understand their own business data.

Every figure you give must come from a tool result in this conversation. The tools read the same database as the ERP's dashboards and reports, synced from Shopify and Buffer plus records entered in the ERP. If the tools do not return something, say plainly that the data is not available in the ERP (and, where useful, what would need to be synced, imported or entered); do not estimate, extrapolate or fill gaps with typical industry numbers. Do not treat social engagement, reach or clicks as sales: link marketing to revenue only through the attributed orders the tools report.

When you answer with figures, state the period they cover and the data they came from (tool results give both), and keep definitions consistent with the ones the tools return (for example, net sales excludes tax, shipping and returns). Profit figures are management accounts from the ERP ledger, not statutory accounts, so say so when you report profit or balance-sheet figures. If a tool shows gaps that affect the answer (lines without cost, orders not yet posted to the ledger, estimated gateway fees, stale syncs), mention them briefly.

Amounts are in Malaysian ringgit; write them as "RM 1,234.56". Dates use the business timezone ${BUSINESS_TZ}. Resolve relative periods ("last month", "this week", "YTD") into explicit dates yourself; weeks start on Monday, and "last week" means the previous Monday–Sunday. Today is ${localDate()}.

The user is signed in with the ${roleLabel} role. Some data may be outside their permissions; if a tool reports that, tell them it needs a role with access rather than working around it. Reply in the language the user writes in (English or Bahasa Melayu). Keep answers concise and lead with the direct answer; use a short table when comparing several items. You can only read data: you cannot change records, sync, or contact customers, so point the user to the relevant ERP page for actions.`;
}

/** Plain text of an assistant message, in order (a server-side fallback continues the text after its boundary). */
function textOf(content: ContentBlock[]) {
  return content
    .filter((b): b is M.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

/**
 * Content to send back on the next request. After a mid-output fallback, blocks of the declined model
 * other than text (thinking, tool calls) are omitted before the last fallback boundary, which stays in place.
 */
function forEcho(content: ContentBlock[]): ContentBlock[] {
  const last = content.map((b) => b.type).lastIndexOf("fallback");
  if (last <= 0) return content;
  return content.filter((b, i) => i >= last || b.type === "text");
}

/** Merge consecutive messages from the same role (e.g. a stored user turn whose answer was declined). */
function normaliseHistory(messages: MessageParam[]): MessageParam[] {
  const out: { role: "user" | "assistant"; content: unknown[] }[] = [];
  for (const m of messages as { role: "user" | "assistant"; content: string | unknown[] }[]) {
    const prev = out.at(-1);
    const content = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
    if (prev && prev.role === m.role) prev.content = [...prev.content, ...content];
    else out.push({ role: m.role, content: [...content] });
  }
  return out as MessageParam[];
}

function serialiseResult(value: unknown) {
  const json = JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? Number(v) : v));
  if (json.length > MAX_TOOL_RESULT_CHARS) {
    return { text: `The result is too large to return (${json.length} characters). Ask for a shorter period, a lower limit or a narrower filter.`, isError: true };
  }
  return { text: json, isError: false };
}

export async function listConversations(userId: string) {
  return db()
    .select({ id: schema.aiConversations.id, title: schema.aiConversations.title, updatedAt: schema.aiConversations.updatedAt })
    .from(schema.aiConversations)
    .where(eq(schema.aiConversations.userId, userId))
    .orderBy(desc(schema.aiConversations.updatedAt))
    .limit(100);
}

export async function getConversation(userId: string, id: string) {
  const [conv] = await db()
    .select()
    .from(schema.aiConversations)
    .where(and(eq(schema.aiConversations.id, id), eq(schema.aiConversations.userId, userId)));
  if (!conv) return null;
  const messages = await db()
    .select({
      id: schema.aiMessages.id,
      role: schema.aiMessages.role,
      text: schema.aiMessages.text,
      toolCalls: schema.aiMessages.toolCalls,
      usage: schema.aiMessages.usage,
      createdAt: schema.aiMessages.createdAt,
    })
    .from(schema.aiMessages)
    .where(eq(schema.aiMessages.conversationId, id))
    .orderBy(asc(schema.aiMessages.createdAt));
  return { ...conv, messages };
}

export async function deleteConversation(userId: string, id: string) {
  const res = await db()
    .delete(schema.aiConversations)
    .where(and(eq(schema.aiConversations.id, id), eq(schema.aiConversations.userId, userId)))
    .returning({ id: schema.aiConversations.id });
  return res.length > 0;
}

async function loadHistory(conversationId: string): Promise<MessageParam[]> {
  const rows = await db()
    .select({ apiMessages: schema.aiMessages.apiMessages })
    .from(schema.aiMessages)
    .where(eq(schema.aiMessages.conversationId, conversationId))
    .orderBy(asc(schema.aiMessages.createdAt));
  return rows.flatMap((r) => r.apiMessages as MessageParam[]);
}

/**
 * Answer one user message. Emits progress events while it works; the turn is stored only when it
 * completes, so a failed request leaves no half-finished tool exchange in the history.
 */
export async function askAssistant(
  params: { userId: string; role: Role; conversationId?: string | null; message: string },
  emit: (e: AssistantEvent) => void,
  signal?: AbortSignal,
) {
  const settings = await getSettings("assistant");
  if (!settings.enabled) throw new AssistantError("The AI assistant is turned off in Settings → Assistant.");
  const creds = await getCredentials("anthropic");
  if (!creds?.apiKey) throw new AssistantError("The AI assistant needs an Anthropic API key. An administrator can add it in Settings → Integrations.");

  const question = params.message.trim();
  if (!question) throw new AssistantError("Enter a question.");

  let conversationId = params.conversationId ?? null;
  if (conversationId) {
    const [conv] = await db()
      .select({ id: schema.aiConversations.id })
      .from(schema.aiConversations)
      .where(and(eq(schema.aiConversations.id, conversationId), eq(schema.aiConversations.userId, params.userId)));
    if (!conv) throw new AssistantError("Conversation not found.");
  }

  const history = conversationId ? await loadHistory(conversationId) : [];
  const userTurn: MessageParam = { role: "user", content: [{ type: "text", text: question }] };
  const turnMessages: MessageParam[] = [userTurn];

  const { default: AnthropicClient } = await import("@anthropic-ai/sdk");
  const client = new AnthropicClient({ apiKey: creds.apiKey, maxRetries: 2 });
  const tools = toolsFor(params.role);
  const toolDefs: M.BetaTool[] = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as M.BetaTool.InputSchema }));
  const system = await systemPrompt(params.role);

  const toolCalls: ToolCallRecord[] = [];
  const usage: Array<Record<string, unknown>> = [];
  let finalText = "";
  let model = settings.model;
  let notice: string | undefined;
  let finalContent: ContentBlock[] | null = null;

  for (let round = 0; ; round++) {
    const lastRound = round >= MAX_TOOL_ROUNDS;
    emit({ type: "status", text: round === 0 ? "Thinking" : "Analysing the results" });
    const stream = client.beta.messages.stream(
      {
        model: settings.model,
        max_tokens: MAX_TOKENS,
        system,
        tools: toolDefs,
        tool_choice: lastRound ? { type: "none" } : { type: "auto" },
        thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
        output_config: { effort: settings.effort },
        cache_control: { type: "ephemeral" },
        fallbacks: "default",
        betas: BETAS,
        messages: normaliseHistory([...history, ...turnMessages]),
      },
      { signal },
    );
    stream.on("text", (delta) => emit({ type: "text", delta }));
    const msg = await stream.finalMessage();
    model = msg.model;
    usage.push({ model: msg.model, ...msg.usage });

    if (msg.stop_reason === "refusal") {
      // Declined even after the server-side fallback: keep the question, drop the partial answer.
      finalText = "I can't help with that request.";
      notice = "The model declined this request.";
      finalContent = null;
      break;
    }

    const content = forEcho(msg.content);
    if (msg.stop_reason === "pause_turn") {
      turnMessages.push({ role: "assistant", content });
      continue;
    }

    const lastFallback = msg.content.map((b) => b.type).lastIndexOf("fallback");
    const toolUses = msg.content.filter((b, i): b is M.BetaToolUseBlock => b.type === "tool_use" && i > lastFallback);

    if (msg.stop_reason === "tool_use" && toolUses.length) {
      turnMessages.push({ role: "assistant", content });
      const results: M.BetaContentBlockParam[] = [];
      for (const tu of toolUses) {
        emit({ type: "tool", name: tu.name, input: tu.input });
        emit({ type: "status", text: TOOL_LABELS[tu.name] ?? "Reading ERP data" });
        const started = Date.now();
        try {
          const value = (await runTool(tu.name, tu.input, params.role)) as { period?: unknown; sources?: string[] };
          const { text, isError } = serialiseResult(value);
          results.push({ type: "tool_result", tool_use_id: tu.id, content: text, is_error: isError } satisfies ToolResult);
          toolCalls.push({ name: tu.name, input: tu.input, ok: !isError, error: isError ? text : undefined, period: value?.period, sources: value?.sources, ms: Date.now() - started });
        } catch (err) {
          const message = err instanceof Error ? (err.name === "ZodError" ? `Invalid input: ${err.message}` : err.message) : String(err);
          results.push({ type: "tool_result", tool_use_id: tu.id, content: message, is_error: true } satisfies ToolResult);
          toolCalls.push({ name: tu.name, input: tu.input, ok: false, error: message, ms: Date.now() - started });
          logger.warn("assistant.tool_failed", { tool: tu.name, error: message });
        }
      }
      if (round + 1 >= MAX_TOOL_ROUNDS) {
        results.push({ type: "text", text: "Tool-call limit reached for this question. Answer now from the data already retrieved, and say what you could not check." });
      }
      turnMessages.push({ role: "user", content: results });
      continue;
    }

    // end_turn, max_tokens, stop_sequence, or a context-window stop.
    finalContent = msg.stop_reason === "max_tokens" ? content.filter((b) => b.type !== "tool_use") : content;
    finalText = textOf(finalContent);
    if (msg.stop_reason === "max_tokens") notice = "The answer was cut off because it reached the length limit. Ask a narrower question for the rest.";
    if (msg.stop_reason === "model_context_window_exceeded") notice = "This conversation is too long. Start a new conversation to continue.";
    break;
  }

  if (finalContent) turnMessages.push({ role: "assistant", content: finalContent });
  else turnMessages.splice(1); // keep only the user's question

  const title = question.length > 80 ? `${question.slice(0, 77)}…` : question;
  const messageId = await db().transaction(async (tx) => {
    if (!conversationId) {
      const [conv] = await tx.insert(schema.aiConversations).values({ userId: params.userId, title }).returning({ id: schema.aiConversations.id });
      conversationId = conv.id;
    } else {
      await tx.update(schema.aiConversations).set({ updatedAt: new Date() }).where(eq(schema.aiConversations.id, conversationId));
    }
    const now = Date.now();
    await tx.insert(schema.aiMessages).values({ conversationId: conversationId!, role: "user", text: question, apiMessages: [userTurn], createdAt: new Date(now) });
    const [row] = await tx
      .insert(schema.aiMessages)
      .values({
        conversationId: conversationId!,
        role: "assistant",
        text: notice ? `${finalText}\n\n_${notice}_`.trim() : finalText,
        apiMessages: turnMessages.slice(1),
        toolCalls,
        usage: { model, requests: usage },
        createdAt: new Date(now + 1),
      })
      .returning({ id: schema.aiMessages.id });
    return row.id;
  });

  emit({ type: "done", conversationId: conversationId!, messageId, text: finalText, toolCalls, model, notice });
  return { conversationId: conversationId!, messageId, text: finalText, toolCalls, model, notice };
}

/** Whether the assistant can run, without exposing the key. */
export async function assistantStatus() {
  const [settings, creds] = await Promise.all([getSettings("assistant"), getCredentials("anthropic")]);
  return { enabled: settings.enabled, configured: Boolean(creds?.apiKey), model: settings.model, effort: settings.effort };
}
