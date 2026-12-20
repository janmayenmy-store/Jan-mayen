import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { clearChallengeCookie, clientInfo, createSession, readChallengeCookie } from "@/lib/auth/session";
import { errorResponse } from "@/lib/api";
import { verifyLoginChallenge } from "@/lib/services/two-factor";

const Body = z.object({ code: z.string().trim().min(6).max(20) });

const MESSAGES = {
  expired: { status: 401, error: "This sign-in step has expired. Enter your email and password again." },
  invalid: { status: 401, error: "That code is incorrect. Enter the current 6-digit code from your authenticator app, or a recovery code." },
  too_many: { status: 401, error: "Too many incorrect codes. Enter your email and password again." },
  locked: { status: 429, error: "Too many failed attempts. The account is locked for 15 minutes." },
  inactive: { status: 401, error: "This account has been deactivated. Contact your administrator." },
  rate_limited: { status: 429, error: "Too many sign-in attempts from this network. Try again in 15 minutes." },
} as const;

/** The second sign-in step: an authenticator code or a one-time recovery code. */
export async function POST(req: NextRequest) {
  try {
    const body = Body.parse(await req.json());
    const { ip, userAgent } = await clientInfo();
    const result = await verifyLoginChallenge(await readChallengeCookie(), body.code, ip);
    if (!result.ok) {
      if (result.reason !== "invalid") await clearChallengeCookie();
      await audit({ userId: result.userId ?? null, action: "auth.two_factor_failed", summary: result.reason, ip, userAgent });
      const m = MESSAGES[result.reason];
      return NextResponse.json({ error: m.error, details: { restart: result.reason !== "invalid" } }, { status: m.status });
    }
    await clearChallengeCookie();
    await createSession(result.userId);
    const left = result.factor.method === "recovery" ? result.factor.codesLeft : null;
    await audit({
      userId: result.userId,
      action: "auth.login",
      summary: left === null ? "With authenticator code" : `With a recovery code (${left} left)`,
      ip,
      userAgent,
    });
    return NextResponse.json({ ok: true, recoveryCodesLeft: left });
  } catch (err) {
    return errorResponse(err, req);
  }
}
