import { z } from "zod";
import { route, zDate, zUuid, badRequest } from "@/lib/api";
import { localDate } from "@/lib/dates";
import { recordFollowerSnapshot } from "@/lib/services/social-import";

/** Manual follower count for a channel on a date (the Buffer API does not provide follower counts). */
export const POST = route(
  { permission: "social.manage", body: z.object({ channelId: zUuid, date: zDate, followers: z.number().int("Followers must be a whole number").min(0).max(1_000_000_000) }) },
  async ({ body, user }) => {
    if (body.date > localDate()) throw badRequest("The date cannot be in the future");
    await recordFollowerSnapshot(user.id, { ...body, source: "manual" });
    return { message: `Saved ${body.followers.toLocaleString("en-MY")} followers for ${body.date}.` };
  },
);
