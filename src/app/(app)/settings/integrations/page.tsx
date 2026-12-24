import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { credentialMetadata, getCredentials } from "@/lib/integrations/credentials";
import { webhookEndpoint } from "@/lib/integrations/shopify/webhooks";
import { formatDateTime } from "@/lib/dates";
import { IntegrationForm, type IntegrationField } from "./integration-form";

export const metadata = { title: "Integrations" };

const FORMS: { provider: "shopify" | "buffer" | "anthropic" | "smtp" | "myinvois_sandbox" | "myinvois_production"; title: string; description: string; fields: IntegrationField[] }[] = [
  {
    provider: "shopify",
    title: "Shopify",
    description:
      "Products, variants, inventory, customers and orders are read from the Shopify Admin API. Shopify remains the storefront: the ERP never changes products, prices or orders there. Stock is pushed only if you turn on push mode in Business rules.",
    fields: [
      { name: "shopDomain", label: "Store domain", placeholder: "your-store.myshopify.com", required: true, hint: "The permanent .myshopify.com domain" },
      { name: "clientId", label: "Client ID", hint: "From the app in the Shopify Dev Dashboard" },
      { name: "clientSecret", label: "Client secret", secret: true },
      { name: "adminAccessToken", label: "Admin API access token (legacy custom app)", secret: true, hint: "Only if you use an existing shpat_ token instead of a client ID and secret" },
      { name: "webhookSecret", label: "Webhook signing secret", secret: true, hint: "Leave blank to use the client secret" },
    ],
  },
  {
    provider: "buffer",
    title: "Buffer",
    description:
      "Channels, sent posts and post metrics are read from the Buffer API. Buffer does not provide follower counts or link clicks through its API; import those from CSV on the Social Media Analytics page.",
    fields: [
      { name: "apiKey", label: "API key", secret: true, required: true, hint: "Buffer → Settings → API" },
      { name: "organizationId", label: "Organization ID", hint: "Optional when the key has access to one organization" },
    ],
  },
  {
    provider: "anthropic",
    title: "Anthropic (AI Business Assistant)",
    description: "The assistant sends questions and the ERP figures it reads to the Anthropic API. The key is stored encrypted and used only on the server.",
    fields: [{ name: "apiKey", label: "API key", secret: true, required: true }],
  },
  {
    provider: "myinvois_sandbox",
    title: "LHDN MyInvois — sandbox",
    description:
      "For test submissions to LHDN's pre-production system. Register the ERP as an ERP system in the MyInvois pre-production portal (preprod.myinvois.hasil.gov.my) and enter the client ID and secret it issues. Saving logs in once to check them; no document is sent.",
    fields: [
      { name: "clientId", label: "Client ID", required: true },
      { name: "clientSecret", label: "Client secret", secret: true, hint: "Leave blank to keep the stored secret" },
    ],
  },
  {
    provider: "myinvois_production",
    title: "LHDN MyInvois — production",
    description:
      "For legal e-Invoices. Register the ERP system in the MyInvois portal (myinvois.hasil.gov.my) and enter its client ID and secret. Documents go to production only when Settings → Company sets the e-Invoice environment to production.",
    fields: [
      { name: "clientId", label: "Client ID", required: true },
      { name: "clientSecret", label: "Client secret", secret: true, hint: "Leave blank to keep the stored secret" },
    ],
  },
  {
    provider: "smtp",
    title: "Email (SMTP)",
    description: "Used to send scheduled reports and alerts.",
    fields: [
      { name: "host", label: "SMTP host", required: true },
      { name: "port", label: "Port", type: "number", required: true, placeholder: "587" },
      { name: "secure", label: "Use TLS from the start (port 465)", type: "checkbox" },
      { name: "user", label: "Username" },
      { name: "password", label: "Password", secret: true },
      { name: "from", label: "From address", required: true, placeholder: "JAN MAYEN ERP <reports@yourdomain>" },
    ],
  },
];

export default async function IntegrationsPage() {
  await requireUser("integrations.manage");
  const meta = await credentialMetadata();
  const shopify = await getCredentials("shopify");
  const smtp = await getCredentials("smtp");
  let endpoint: string | null = null;
  try {
    endpoint = webhookEndpoint();
  } catch {
    endpoint = null;
  }
  return (
    <div className="space-y-5">
      <Notice tone="info">
        Credentials are tested before they are saved, then stored encrypted (AES-256-GCM) in the database. They are never shown again or sent to the browser.
      </Notice>
      {FORMS.map((f) => {
        const m = meta[f.provider];
        const md = (m?.metadata ?? {}) as Record<string, unknown>;
        const initial: Record<string, unknown> =
          f.provider === "shopify" ? { shopDomain: shopify?.shopDomain ?? "", clientId: shopify?.clientId ?? "" } : f.provider === "smtp" && smtp ? { host: smtp.host, port: smtp.port, secure: smtp.secure, user: smtp.user ?? "", from: smtp.from } : f.provider === "buffer" ? { organizationId: md.organizationId ?? "" } : f.provider.startsWith("myinvois") ? { clientId: md.clientId ?? "" } : {};
        const details = Object.entries(md)
          .filter(([k, v]) => k !== "hints" && v !== null && typeof v !== "object")
          .map(([k, v]) => ({ label: k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()), value: String(v) }));
        const hints = Object.entries((md.hints ?? {}) as Record<string, string>).map(([k, v]) => ({ label: `${k} (stored)`, value: <span className="font-mono">{v}</span> }));
        return (
          <Card key={f.provider}>
            <CardHeader title={f.title} description={f.description} actions={m ? <Badge tone="positive">Connected</Badge> : <Badge>Not connected</Badge>} />
            <CardBody className="space-y-5">
              {m && (
                <DefinitionList
                  items={[
                    ...details,
                    ...hints,
                    { label: "Saved", value: m.source === "environment" ? "From environment variables" : formatDateTime(m.updatedAt) },
                  ]}
                />
              )}
              {m?.source === "environment" ? (
                <p className="text-[12.5px] text-graphite">This integration is configured through server environment variables. Change it there, or save values here to override them.</p>
              ) : null}
              <IntegrationForm provider={f.provider} fields={f.fields} initial={initial} configured={!!m} />
              {f.provider === "shopify" && m && (
                <div className="border-t border-line pt-4">
                  <h3 className="text-[13px] font-medium">Webhooks</h3>
                  <p className="mt-1 text-[12.5px] text-graphite">
                    Webhooks deliver order, product, customer and stock changes within seconds. Scheduled syncs catch anything a webhook misses.
                    {endpoint ? (
                      <>
                        {" "}
                        Endpoint: <span className="font-mono">{endpoint}</span>
                      </>
                    ) : (
                      " Set APP_URL to the public HTTPS address of the ERP to enable them."
                    )}
                  </p>
                  {endpoint && (
                    <div className="mt-3">
                      <ActionButton url="/api/integrations/shopify/webhooks" size="sm">
                        Register or repair webhooks
                      </ActionButton>
                    </div>
                  )}
                </div>
              )}
            </CardBody>
          </Card>
        );
      })}
    </div>
  );
}
