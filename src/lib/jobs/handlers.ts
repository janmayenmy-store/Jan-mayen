/**
 * Job handlers implemented by feature modules (Buffer sync, CRM refresh, reports, extra housekeeping).
 * The worker calls these; keeping them in one registry avoids circular imports between modules.
 */
import type { BufferSyncJob, EinvoiceStatusJob, ReportJob } from "./queue";
import { pollEinvoices } from "@/lib/services/einvoice-submission";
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
  einvoiceStatus?: (job: EinvoiceStatusJob) => Promise<unknown>;
} = {
  bufferSync: (job) => runBufferSync({ trigger: job.trigger, userId: job.userId, full: job.full }),
  crmRefresh: () => refreshCustomerMetrics(),
  report: (job) => generateScheduledReport(job),
  // Nightly catch-up so Shopify-side stock changes always reach the ledger (audit finding C1).
  // LHDN validates e-Invoices after accepting them: follow submissions, and valid documents in the 72-hour window.
  einvoiceStatus: (job) => pollEinvoices({ documents: job.documents }),
  maintenance: async () => ((await getSettings("accounting")).autoPostShopify ? postShopifyStockDifferences(null) : null),
};
