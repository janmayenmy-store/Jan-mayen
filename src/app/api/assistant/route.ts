import { z } from "zod";
import { route, HttpError } from "@/lib/api";
import { askAssistant, assistantStatus, type AssistantEvent } from "@/lib/services/assistant/assistant";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";

export const maxDuration = 300;

export const GET = route({ permission: "ai.use" }, async () => assistantStatus());

/**
 * Ask the assistant. The response is newline-delimited JSON: progress events ("status", "tool", "text")
 * followed by one "done" or "error" event.
 */
export const POST = route(
  { permission: "ai.use", auditorSafe: true, body: z.object({ conversationId: z.string().uuid().nullish(), message: z.string().trim().min(1).max(4000) }) },
  async ({ req, user, body, client }) => {
    const status = await assistantStatus();
    if (!status.enabled) throw new HttpError(409, "The AI assistant is turned off in Settings.");
    if (!status.configured) throw new HttpError(409, "The AI assistant needs an Anthropic API key. An administrator can add it in Settings → Integrations.");

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (e: AssistantEvent) => {
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
          } catch {
            /* client went away */
          }
        };
        try {
          const result = await askAssistant({ userId: user.id, role: user.role, conversationId: body.conversationId, message: body.message }, send, req.signal);
          await audit({
            userId: user.id,
            action: "assistant.ask",
            entityType: "ai_conversation",
            entityId: result.conversationId,
            after: { tools: result.toolCalls.map((t) => t.name), model: result.model },
            ip: client.ip,
            userAgent: client.userAgent,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (!req.signal.aborted) logger.warn("assistant.failed", { userId: user.id, error: message });
          send({ type: "error", message: friendlyError(err) });
        } finally {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      },
    });
    return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
  },
);

function friendlyError(err: unknown) {
  const status = (err as { status?: number })?.status;
  if (status === 401) return "The Anthropic API key was rejected. An administrator can update it in Settings → Integrations.";
  if (status === 429) return "The AI service is busy or the usage limit was reached. Try again in a minute.";
  if (status === 529 || status === 503) return "The AI service is temporarily overloaded. Try again shortly.";
  if (err instanceof Error && err.name === "AssistantError") return err.message;
  if (err instanceof Error && /abort/i.test(err.name)) return "Stopped.";
  return "The assistant could not answer. The error has been logged.";
}
