import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { clientInfo, createSession, setChallengeCookie } from "@/lib/auth/session";
import { errorResponse } from "@/lib/api";
import { attemptLogin } from "@/lib/services/auth-service";
import { createLoginChallenge } from "@/lib/services/two-factor";

const Body = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) });

const MESSAGES = {
  invalid: "The email or password is incorrect.",
  locked: "Too many failed attempts. The account is locked for 15 minutes.",
  rate_limited: "Too many sign-in attempts from this network. Try again in 15 minutes.",
  inactive: "This account has been deactivated. Contact your administrator.",
};

export async function POST(req: NextRequest) {
  try {
    const body = Body.parse(await req.json());
    const { ip, userAgent } = await clientInfo();
    const result = await attemptLogin(body.email, body.password, ip);
    if (!result.ok) {
      await audit({ action: "auth.login_failed", summary: `${body.email.toLowerCase()}: ${result.reason}`, ip, userAgent });
      return NextResponse.json({ error: MESSAGES[result.reason] }, { status: result.reason === "invalid" ? 401 : 429 });
    }
    if (result.twoFactor) {
      // The password was right, but no session yet: the browser gets a short-lived code-step cookie instead.
      const { token, expiresAt } = await createLoginChallenge(result.userId, ip);
      await setChallengeCookie(token, expiresAt);
      await audit({ userId: result.userId, action: "auth.password_ok_code_required", ip, userAgent });
      return NextResponse.json({ ok: true, twoFactor: true });
    }
    await createSession(result.userId);
    await audit({ userId: result.userId, action: "auth.login", ip, userAgent });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err, req);
  }
}
