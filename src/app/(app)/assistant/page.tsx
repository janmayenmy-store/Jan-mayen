import { PageHeader, Notice, LinkButton } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { assistantStatus, listConversations } from "@/lib/services/assistant/assistant";
import { AssistantChat } from "./assistant-chat";

export const metadata = { title: "AI Business Assistant" };

export default async function AssistantPage() {
  const user = await requireUser("ai.use");
  const [status, conversations] = await Promise.all([assistantStatus(), listConversations(user.id)]);
  const ready = status.enabled && status.configured;
  return (
    <>
      <PageHeader
        title="AI Business Assistant"
        description="Ask questions about sales, stock, customers, marketing and finances. Answers use only ERP records you are allowed to see, and show which data and period they came from."
      />
      {!ready && (
        <div className="mb-6">
          <Notice tone="caution" title={status.enabled ? "Anthropic API key needed" : "Assistant turned off"}>
            {status.enabled
              ? "The assistant uses the Anthropic API. An administrator can add an API key in Settings → Integrations. The key is stored encrypted on the server and never sent to the browser."
              : "An administrator has turned the assistant off in Settings → Business rules."}
            {can(user.role, "integrations.manage") && (
              <div className="mt-3">
                <LinkButton href="/settings/integrations" size="sm">
                  Open integrations
                </LinkButton>
              </div>
            )}
          </Notice>
        </div>
      )}
      <AssistantChat
        ready={ready}
        initialConversations={conversations.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt.toISOString() }))}
      />
    </>
  );
}
