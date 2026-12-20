import { z } from "zod";
import { route } from "@/lib/api";
import { destroyOtherSessions } from "@/lib/auth/session";
import { confirmEnrolment, disableTwoFactor, regenerateRecoveryCodes, startEnrolment } from "@/lib/services/two-factor";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("confirm"), code: z.string().trim().min(6).max(12) }),
  z.object({ action: z.literal("disable"), password: z.string().min(1).max(200), code: z.string().trim().min(6).max(20) }),
  z.object({ action: z.literal("regenerate"), password: z.string().min(1).max(200), code: z.string().trim().min(6).max(20) }),
]);

/**
 * Two-factor sign-in for the signed-in user. Every role may use it (the read-only Auditor too: it changes only their
 * own sign-in, not a business record).
 */
export const POST = route({ permission: [], body: Body, auditorSafe: true }, async ({ user, body, client }) => {
  switch (body.action) {
    case "start": {
      const { secret, uri, qrSvg } = await startEnrolment(user.id);
      return { secret, uri, qrSvg };
    }
    case "confirm": {
      const { recoveryCodes } = await confirmEnrolment(user.id, body.code, client);
      // A newly protected account should not stay signed in on devices that signed in with the password alone.
      await destroyOtherSessions(user.id, user.sessionId);
      return { ok: true, recoveryCodes, message: "Two-factor sign-in is on. Other devices have been signed out." };
    }
    case "disable":
      await disableTwoFactor(user.id, body.password, body.code, client);
      return { ok: true, message: "Two-factor sign-in is off." };
    case "regenerate": {
      const { recoveryCodes } = await regenerateRecoveryCodes(user.id, body.password, body.code, client);
      return { ok: true, recoveryCodes, message: "New recovery codes created. The old ones no longer work." };
    }
  }
});
