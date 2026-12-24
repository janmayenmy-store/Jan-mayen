import { draftItemRoutes } from "@/lib/draft-routes";

const r = draftItemRoutes("expense", "accounting.manage");
export const PUT = r.PUT;
export const DELETE = r.DELETE;
