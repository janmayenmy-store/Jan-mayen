import { z } from "zod";
import { inArray } from "drizzle-orm";
import { badRequest, route, zDate, zMoney } from "@/lib/api";
import { db, schema } from "@/lib/db";
import { submitForPosting, submitResponse } from "@/lib/services/approvals";

const body = z.object({
  date: zDate,
  description: z.string().trim().min(3, "Describe the entry").max(300),
  /** Required when a line is on payables (2000) or receivables (1100). */
  controlReason: z.string().trim().max(500).nullable().optional(),
  lines: z
    .array(
      z.object({
        accountCode: z.string().trim().min(1, "Choose an account"),
        debit: zMoney.nullable().optional(),
        credit: zMoney.nullable().optional(),
        description: z.string().trim().max(200).nullable().optional(),
        supplierId: z.string().uuid().nullable().optional(),
        /** The customer on a receivables line, by Shopify email (customers are too many for a picker). */
        customerEmail: z.string().trim().toLowerCase().email("Enter the customer's email").nullable().optional(),
      }),
    )
    .min(2, "A journal needs at least two lines"),
  /** Posting a saved draft: it is removed when this posts or goes for approval. */
  draftId: z.string().uuid().nullable().optional(),
});

/**
 * Manual journal on the management ledger. Balanced debits and credits; the period lock and control-account rules are
 * enforced. At or above the approval threshold it is held for a second person's approval instead of posted.
 */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user }) => {
  const emails = [...new Set(body.lines.map((l) => l.customerEmail).filter((e): e is string => !!e))];
  const customers = emails.length ? await db().select({ id: schema.customers.id, email: schema.customers.email }).from(schema.customers).where(inArray(schema.customers.email, emails)) : [];
  const byEmail = new Map<string, string[]>();
  for (const c of customers) if (c.email) byEmail.set(c.email.toLowerCase(), [...(byEmail.get(c.email.toLowerCase()) ?? []), c.id]);
  for (const e of emails) {
    const ids = byEmail.get(e) ?? [];
    if (ids.length === 0) throw badRequest(`No customer has the email ${e}`);
    if (ids.length > 1) throw badRequest(`More than one customer has the email ${e}; merge them in Shopify first`);
  }
  const res = await submitForPosting("manual_journal", {
    date: body.date,
    description: body.description,
    controlReason: body.controlReason ?? null,
    lines: body.lines.map((l) => ({
      accountCode: l.accountCode,
      debit: l.debit ?? 0,
      credit: l.credit ?? 0,
      description: l.description ?? undefined,
      supplierId: l.supplierId ?? null,
      customerId: l.customerEmail ? byEmail.get(l.customerEmail)![0] : null,
    })),
  }, user, { draft: body.draftId ? { kind: "journal", id: body.draftId } : null });
  return submitResponse(res);
});
