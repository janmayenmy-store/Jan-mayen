/**
 * Job handlers implemented by feature modules (Buffer sync, CRM refresh, reports, extra housekeeping).
 * The worker calls these; keeping them in one registry avoids circular imports between modules.
 */
import type { BufferSyncJob, ReportJob } from "./queue";
import { runBufferSync } from "@/lib/integrations/buffer/sync";
import { refreshCustomerMetrics } from "@/lib/services/crm";
import { generateScheduledReport } from "@/lib/services/reports/scheduled";
import { postShopifyStockDifferences } from "@/lib/services/stock-posting";
import { getSettings } from "@/lib/settings";

export const jobHandlers: {
  bufferSync?: (job: BufferSyncJob) => Promise<unknown>;
  crmRefresh?: () => Promise<unknown>;
  report?: (job: ReportJob) => Promise<unknown>;
  maintenance?: () => Promise<unknown>;
} = {
  bufferSync: (job) => runBufferSync({ trigger: job.trigger, userId: job.userId, full: job.full }),
  crmRefresh: () => refreshCustomerMetrics(),
  report: (job) => generateScheduledReport(job),
  // Nightly catch-up so Shopify-side stock changes always reach the ledger (audit finding C1).
  maintenance: async () => ((await getSettings("accounting")).autoPostShopify ? postShopifyStockDifferences(null) : null),
};
