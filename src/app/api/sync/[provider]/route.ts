import { z } from "zod";
import { route, badRequest } from "@/lib/api";
import { audit } from "@/lib/audit";
import { getCredentials } from "@/lib/integrations/credentials";
import { runShopifySync, SHOPIFY_RESOURCES } from "@/lib/integrations/shopify/sync";
import { runBufferSync } from "@/lib/integrations/buffer/sync";
import { refreshCustomerMetrics } from "@/lib/services/crm";
import { dispatch } from "@/lib/jobs/dispatch";
import { QUEUES, type BufferSyncJob, type ShopifySyncJob } from "@/lib/jobs/queue";

export const maxDuration = 800;

/** Manual sync ("Sync now"). Reads from Shopify/Buffer only; it never writes to them. */
export const POST = route(
  { permission: "sync.run", body: z.object({ resources: z.array(z.enum(["products", "customers", "orders", "inventory"])).optional(), full: z.boolean().default(false) }) },
  async ({ params, body, user, client }) => {
    const provider = params.provider;
    let res;
    if (provider === "shopify") {
      if (!(await getCredentials("shopify"))) throw badRequest("Connect Shopify in Settings → Integrations first");
      const job: ShopifySyncJob = { resources: body.resources ?? SHOPIFY_RESOURCES, full: body.full, trigger: "manual", userId: user.id };
      res = await dispatch(QUEUES.shopifySync, job, async () => {
        await runShopifySync(job);
        await refreshCustomerMetrics();
      });
    } else if (provider === "buffer") {
      if (!(await getCredentials("buffer"))) throw badRequest("Connect Buffer in Settings → Integrations first");
      const job: BufferSyncJob = { full: body.full, trigger: "manual", userId: user.id };
      res = await dispatch(QUEUES.bufferSync, job, () => runBufferSync(job));
    } else if (provider === "crm") {
      res = await dispatch(QUEUES.crmRefresh, {}, () => refreshCustomerMetrics());
    } else throw badRequest("Unknown sync provider");

    await audit({ userId: user.id, action: `sync.${provider}.manual`, entityType: "sync", entityId: provider, after: { ...body, mode: res.mode }, ...client });
    return {
      ...res,
      message:
        res.mode === "queued"
          ? res.alreadyQueued
            ? "A sync is already queued; it will include the latest changes."
            : "Sync queued. Progress appears in the sync log."
          : "The background worker is not running, so the sync is running in the web server. Refresh the sync log in a minute.",
    };
  },
);
