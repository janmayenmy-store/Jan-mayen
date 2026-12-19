import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { hashPassword, validatePasswordStrength, verifyPassword } from "@/lib/auth/password";
import { clientInfo, createSession, destroyAllSessionsFor, getSessionUser } from "@/lib/auth/session";
import { errorResponse } from "@/lib/api";
import { db, schema } from "@/lib/db";

const Body = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(1).max(200) });

export async function POST(req: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    const body = Body.parse(await req.json());
    const [row] = await db().select().from(schema.users).where(eq(schema.users.id, user.id));
    if (!(await verifyPassword(body.currentPassword, row.passwordHash))) {
      return NextResponse.json({ error: "Your current password is incorrect." }, { status: 400 });
    }
    const weak = validatePasswordStrength(body.newPassword);
    if (weak) return NextResponse.json({ error: weak }, { status: 400 });
    if (body.newPassword === body.currentPassword) return NextResponse.json({ error: "Choose a password you have not just used." }, { status: 400 });
    await db()
      .update(schema.users)
      .set({ passwordHash: await hashPassword(body.newPassword), mustChangePassword: false, passwordChangedAt: new Date(), updatedAt: new Date() })
      .where(eq(schema.users.id, user.id));
    // Sign out every other device, then issue a fresh session here.
    await destroyAllSessionsFor(user.id);
    await createSession(user.id);
    await audit({ userId: user.id, action: "auth.password_changed", entityType: "user", entityId: user.id, ...(await clientInfo()) });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err, req);
  }
}
