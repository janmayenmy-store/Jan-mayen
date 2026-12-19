import { route } from "@/lib/api";
import { listConversations } from "@/lib/services/assistant/assistant";

export const GET = route({ permission: "ai.use" }, async ({ user }) => ({ conversations: await listConversations(user.id) }));
