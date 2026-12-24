/**
 * Drafts of expenses, manual journals and staff claims.
 *
 * A draft holds the form's values as typed, even incomplete, and is never posted, numbered or counted. Posting it
 * runs the normal checks and approval rules and removes the draft in the same transaction, so a draft cannot be
 * posted twice and a failed posting keeps it. Expense and journal drafts are shared with everyone who may record
 * them; claim drafts are private to the person who saved them.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import type { Role } from "@/lib/db/schema";
import { listExpenses } from "@/lib/services/accounting-queries";
import { approveRequest, submitForPosting } from "@/lib/services/approvals";
import { deleteDraft, getDraft, listDrafts, saveDraft } from "@/lib/services/drafts";
import { createClaim, createEmployee } from "@/lib/services/hr";
import { resetDatabase } from "../helpers/db";

type U = { id: string; role: Role };
let acc: U;
let acc2: U;
let fm: U;
let hr: U;
let staff: U;
let bankId = "";
let rentId = "";
let empId = "";

async function user(role: Role, email: string): Promise<U> {
  const [u] = await db().insert(schema.users).values({ email, name: email.split("@")[0], role, passwordHash: "x" }).returning();
  return { id: u.id, role };
}
const count = async (t: typeof schema.expenses | typeof schema.expenseClaims | typeof schema.drafts) => (await db().select().from(t)).length;

beforeAll(async () => {
  await resetDatabase();
  acc = await user("accountant", "draft-acc1@example.com");
  acc2 = await user("accountant", "draft-acc2@example.com");
  fm = await user("finance_manager", "draft-fm@example.com");
  hr = await user("super_admin", "draft-hr@example.com");
  staff = await user("operations", "draft-staff@example.com");
  [{ id: bankId }] = await db().select().from(schema.bankAccounts).limit(1);
  [{ id: rentId }] = await db().select().from(schema.expenseCategories).where(eq(schema.expenseCategories.name, "Rent"));
  const e = await createEmployee(hr.id, {
    employmentType: "permanent",
    residency: "citizen",
    paymentMethod: "bank_transfer",
    epfEnabled: true,
    socsoEnabled: true,
    socsoCategory: "auto",
    eisEnabled: true,
    lindungEnabled: true,
    hrdEnabled: true,
    pcbEnabled: true,
    taxResident: true,
    pcbCategory: 1,
    childReliefUnits: 0,
    disabled: false,
    spouseDisabled: false,
    zakatMonthly: 0,
    tp3Gross: 0,
    tp3Epf: 0,
    tp3Pcb: 0,
    tp3Zakat: 0,
    fullName: "Nur Example",
    hireDate: "2025-01-06",
    dateOfBirth: "1995-03-01",
    gender: "female",
    basicSalary: 3000,
    userId: staff.id,
  });
  empId = e.id;
});
afterAll(closeDb);

describe("expense drafts", () => {
  let draftId = "";

  it("saves an incomplete expense without posting or numbering anything", async () => {
    const r = await saveDraft(acc, "expense", { expenseDate: "2026-12-10", categoryId: rentId, description: "December rent", amount: null, paymentMethod: "bank" });
    draftId = r.id;
    expect(await count(schema.expenses)).toBe(0);
    expect((await listExpenses({})).rows).toEqual([]);
    const [d] = await listDrafts(acc, "expense");
    expect(d).toMatchObject({ id: draftId, description: "December rent", date: "2026-12-10", amount: null });
  });

  it("is shared with other people who record expenses, who can finish it", async () => {
    await saveDraft(acc2, "expense", { expenseDate: "2026-12-10", categoryId: rentId, description: "December rent", amount: 800, taxAmount: 0, paymentMethod: "bank", bankAccountId: bankId }, draftId);
    const [d] = await listDrafts(acc, "expense");
    expect(d).toMatchObject({ amount: 800, savedBy: "draft-acc2" });
  });

  it("posts with the normal checks, removes the draft, and cannot be posted twice", async () => {
    const payload = { expenseDate: "2026-12-10", categoryId: rentId, description: "December rent", amount: 800, taxAmount: 0, paymentMethod: "bank" as const, bankAccountId: bankId };
    // A posting that fails its checks keeps the draft.
    await expect(submitForPosting("expense", { ...payload, bankAccountId: null }, acc, { draft: { kind: "expense", id: draftId } })).rejects.toThrow(/bank or card account/);
    expect(await getDraft(acc, "expense", draftId)).not.toBeNull();

    const r = await submitForPosting("expense", payload, acc, { draft: { kind: "expense", id: draftId } });
    expect(r.status).toBe("posted");
    expect(await getDraft(acc, "expense", draftId)).toBeNull();
    expect(await count(schema.expenses)).toBe(1);

    await expect(submitForPosting("expense", payload, acc, { draft: { kind: "expense", id: draftId } })).rejects.toThrow(/already been posted or deleted/);
    expect(await count(schema.expenses)).toBe(1);
  });

  it("refuses a draft that is too large, and an id that is not a draft of that kind", async () => {
    await expect(saveDraft(acc, "expense", { description: "x".repeat(70_000) })).rejects.toThrow(/too large/);
    await expect(saveDraft(acc, "expense", { description: "x" }, "not-an-id")).rejects.toThrow(/not found/);
    const j = await saveDraft(acc, "journal", { description: "Accrual" });
    await expect(deleteDraft(acc, "expense", j.id)).rejects.toThrow(/no longer exists/);
    await deleteDraft(acc, "journal", j.id);
    expect(await listDrafts(acc, "journal")).toEqual([]);
  });
});

describe("journal drafts", () => {
  it("keeps an unbalanced journal; once posted for approval, whoever saved it cannot approve it", async () => {
    const d = await saveDraft(fm, "journal", { date: "2026-12-10", description: "Partner capital introduced", lines: [{ accountCode: "1010", debit: 5000 }, { accountCode: "3000", credit: 4000 }] });
    expect((await listDrafts(acc, "journal"))[0]).toMatchObject({ id: d.id, amount: 5000 });

    // An accountant finishes and posts it; journals wait for approval.
    const r = await submitForPosting(
      "manual_journal",
      { date: "2026-12-10", description: "Partner capital introduced", lines: [{ accountCode: "1010", debit: 5000 }, { accountCode: "3000", credit: 5000 }] },
      acc,
      { draft: { kind: "journal", id: d.id } },
    );
    expect(r.status).toBe("pending");
    if (r.status !== "pending") return;
    expect(await listDrafts(acc, "journal")).toEqual([]);
    const [req] = await db().select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, r.requestId));
    expect(req.preparedBy).toBe(fm.id);
    await expect(approveRequest(r.requestId, fm)).rejects.toThrow(/You prepared this document/);
  });
});

describe("claim drafts", () => {
  it("are private to whoever saved them, and submitting removes the draft", async () => {
    const mine = await saveDraft(staff, "my_claim", { expenseDate: "2026-12-01", description: "Taxi to supplier", amount: 32.5 });
    expect(await listDrafts(hr, "my_claim")).toEqual([]);
    expect(await getDraft(hr, "my_claim", mine.id)).toBeNull();
    await expect(deleteDraft(hr, "my_claim", mine.id)).rejects.toThrow(/no longer exists/);
    expect(await count(schema.expenseClaims)).toBe(0);

    // Someone else cannot submit it, and an HR draft id is not an employee's draft.
    const [cat] = await db().select().from(schema.expenseCategories).where(eq(schema.expenseCategories.name, "Flights and transport"));
    const claim = { employeeId: empId, expenseDate: "2026-12-01", categoryId: cat.id, description: "Taxi to supplier", amount: 32.5 };
    await expect(createClaim(hr.id, claim, { selfService: true, draftId: mine.id })).rejects.toThrow(/already been posted or deleted/);
    const hrDraft = await saveDraft(hr, "hr_claim", { ...claim, description: "Paper receipt" });
    await expect(createClaim(staff.id, claim, { selfService: true, draftId: hrDraft.id })).rejects.toThrow(/already been posted or deleted/);
    expect(await count(schema.expenseClaims)).toBe(0);

    const r = await createClaim(staff.id, claim, { selfService: true, draftId: mine.id });
    expect(r.claimNo).toMatch(/^CLM-/);
    expect(await listDrafts(staff, "my_claim")).toEqual([]);
    expect(await count(schema.expenseClaims)).toBe(1);
    expect((await listDrafts(hr, "hr_claim")).map((d) => d.employeeId)).toEqual([empId]);
  });
});
