import { draftCollectionRoutes } from "@/lib/draft-routes";

const r = draftCollectionRoutes("expense", "accounting.manage");
export const POST = r.POST;
