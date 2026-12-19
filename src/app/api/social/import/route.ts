import { z } from "zod";
import { route } from "@/lib/api";
import { importFollowersCsv, importPostsCsv } from "@/lib/services/social-import";

/**
 * CSV imports for data the Buffer API does not provide: follower counts, and post metrics for posts or
 * networks outside Buffer's API window. Values are stored exactly as given; nothing is estimated.
 */
export const POST = route(
  { permission: "social.manage", body: z.object({ kind: z.enum(["followers", "posts"]), text: z.string().min(1).max(5_000_000) }) },
  async ({ body, user }) => {
    if (body.kind === "followers") {
      const res = await importFollowersCsv(user.id, body.text);
      return { ...res, message: `${res.imported} follower count(s) imported${res.skipped.length ? `, ${res.skipped.length} row(s) skipped` : ""}.` };
    }
    const res = await importPostsCsv(user.id, body.text);
    return { ...res, message: `${res.created} post(s) added, ${res.updated} existing post(s) updated${res.skipped.length ? `, ${res.skipped.length} row(s) skipped` : ""}.` };
  },
);
