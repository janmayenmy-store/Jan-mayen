import { route, zUuid } from "@/lib/api";
import { readEmployeePii } from "@/lib/services/hr";

/** Decrypted identifiers; each read is audited. */
export const GET = route({ permission: "hr.pii" }, async ({ params, user, client }) => readEmployeePii(user.id, zUuid.parse(params.id), client));
