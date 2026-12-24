import { draftCollectionRoutes } from "@/lib/draft-routes";

const r = draftCollectionRoutes("my_claim", "self.service");
export const POST = r.POST;
