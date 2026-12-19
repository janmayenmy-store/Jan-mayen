import { NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { clientInfo, destroySession, getSessionUser } from "@/lib/auth/session";

export async function POST() {
  const user = await getSessionUser();
  await destroySession();
  if (user) await audit({ userId: user.id, action: "auth.logout", ...(await clientInfo()) });
  return NextResponse.json({ ok: true });
}
