/**
 * Supplier codes: a new supplier left without a code gets the next running number (SUP-0001, SUP-0002…), numbers
 * already taken by a hand-typed code are skipped, and a code typed by hand is still accepted.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { createSupplier, updateSupplier } from "@/lib/services/suppliers";
import { resetDatabase } from "../helpers/db";

let userId = "";
const base = { currency: "MYR", country: "MY", paymentTermsDays: 30, defaultLeadTimeDays: 21 };
const codeOf = async (id: string) => (await db().select({ code: schema.suppliers.code }).from(schema.suppliers).where(eq(schema.suppliers.id, id)))[0].code;

beforeAll(async () => {
  await resetDatabase();
  [{ id: userId }] = await db().insert(schema.users).values({ email: "sup-codes@example.com", name: "Buyer", role: "super_admin", passwordHash: "x" }).returning();
});
afterAll(closeDb);

describe("supplier codes", () => {
  it("gives running numbers when no code is entered", async () => {
    const a = await createSupplier(userId, { ...base, name: "Example Fabrics Sdn Bhd" });
    const b = await createSupplier(userId, { ...base, code: "", name: "Example Buttons Sdn Bhd" });
    expect([a.code, b.code]).toEqual(["SUP-0001", "SUP-0002"]);
  });

  it("accepts a code typed by hand, and skips a running number already taken", async () => {
    const own = await createSupplier(userId, { ...base, code: "sup-0003", name: "Example Labels" });
    expect(own.code).toBe("SUP-0003");
    const next = await createSupplier(userId, { ...base, name: "Example Packaging" });
    expect(next.code).toBe("SUP-0004");
    await expect(createSupplier(userId, { ...base, code: "SUP-0004", name: "Duplicate" })).rejects.toThrow();
  });

  it("keeps the code when the supplier is edited, unless it is changed on purpose", async () => {
    const s = await createSupplier(userId, { ...base, name: "Example Thread" });
    await updateSupplier(userId, s.id, { ...base, code: s.code, name: "Example Thread Trading" });
    expect(await codeOf(s.id)).toBe("SUP-0005");
    await updateSupplier(userId, s.id, { ...base, code: "A001", name: "Example Thread Trading" });
    expect(await codeOf(s.id)).toBe("A001");
  });
});
