import { draftItemRoutes } from "@/lib/draft-routes";

const r = draftItemRoutes("my_claim", "self.service");
export const PUT = r.PUT;
export const DELETE = r.DELETE;
