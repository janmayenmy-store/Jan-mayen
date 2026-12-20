import { route, notFound, zUuid } from "@/lib/api";
import { deleteConversation, getConversation } from "@/lib/services/assistant/assistant";

export const GET = route({ permission: "ai.use" }, async ({ user, params }) => {
  const conv = await getConversation(user.id, zUuid.parse(params.id));
  if (!conv) throw notFound("Conversation");
  return conv;
});

export const DELETE = route({ permission: "ai.use", auditorSafe: true }, async ({ user, params }) => {
  if (!(await deleteConversation(user.id, zUuid.parse(params.id)))) throw notFound("Conversation");
  return { ok: true };
});
