import { draftItemRoutes } from "@/lib/draft-routes";

const r = draftItemRoutes("journal", "accounting.manage");
export const PUT = r.PUT;
export const DELETE = r.DELETE;
