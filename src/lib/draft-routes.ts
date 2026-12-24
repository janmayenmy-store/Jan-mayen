import { route } from "@/lib/api";
import type { Permission } from "@/lib/auth/rbac";
import type { DraftKind } from "@/lib/db/schema";
import { deleteDraft, draftData, saveDraft } from "@/lib/services/drafts";

/** POST: save a new draft. The body is the form's values as typed; nothing is validated as a document yet. */
export function draftCollectionRoutes(kind: DraftKind, permission: Permission) {
  return {
    POST: route({ permission, body: draftData }, async ({ body, user }) => saveDraft(user, kind, body)),
  };
}

/** PUT: replace a draft's values. DELETE: discard it. */
export function draftItemRoutes(kind: DraftKind, permission: Permission) {
  return {
    PUT: route({ permission, body: draftData }, async ({ body, user, params }) => saveDraft(user, kind, body, params.id)),
    DELETE: route({ permission }, async ({ user, params }) => {
      await deleteDraft(user, kind, params.id);
      return { message: "Draft deleted." };
    }),
  };
}
