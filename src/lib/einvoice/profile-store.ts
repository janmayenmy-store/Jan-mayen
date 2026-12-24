/**
 * A buyer's or supplier's e-Invoice details can include an NRIC or passport number, a home address and a phone
 * number, so they are stored encrypted (AES-256-GCM with APP_ENCRYPTION_KEY), as staff identity numbers are.
 */
import { decryptJson, encryptJson } from "@/lib/crypto";
import { profileSchema, readProfile, type EinvoiceProfile } from "./parties";

type Sealed = { encrypted: string };
const isSealed = (v: unknown): v is Sealed => !!v && typeof v === "object" && typeof (v as Sealed).encrypted === "string";

export function sealProfile(profile: Partial<EinvoiceProfile> | null | undefined): Sealed | null {
  if (!profile) return null;
  return { encrypted: encryptJson(profileSchema.parse(profile)) };
}

export function openProfile(stored: unknown): EinvoiceProfile {
  if (!stored) return readProfile({});
  return readProfile(isSealed(stored) ? decryptJson(stored.encrypted) : stored);
}

/** Flattens a profile for a sectioned form: { "einvoiceProfile.address.city": "…" }. */
export function flattenProfile(profile: EinvoiceProfile, prefix = "einvoiceProfile"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(profile)) {
    if (v && typeof v === "object") for (const [k2, v2] of Object.entries(v)) out[`${prefix}.${k}.${k2}`] = String(v2 ?? "");
    else out[`${prefix}.${k}`] = String(v ?? "");
  }
  return out;
}
