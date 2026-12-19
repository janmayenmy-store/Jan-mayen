import type { FieldDef } from "@/components/forms/entity-form";
import { CAMPAIGN_STATUSES, CAMPAIGN_STATUS_LABEL } from "@/lib/services/marketing";

/** Campaign form fields, shared by the new and edit pages. */
export function campaignFields(tagOptions: { value: string; label: string }[]): FieldDef[] {
  return [
    { name: "name", label: "Campaign name", required: true, placeholder: "e.g. Raya 2027 capsule" },
    { name: "code", label: "Code", required: true, placeholder: "e.g. RAYA27", hint: "Short unique reference; letters, numbers, - and _" },
    { name: "status", label: "Status", type: "select", required: true, options: CAMPAIGN_STATUSES.map((s) => ({ value: s, label: CAMPAIGN_STATUS_LABEL[s] })) },
    { name: "budget", label: "Budget (RM)", type: "money", hint: "Optional; used for budget utilisation" },
    { name: "startDate", label: "Start date", type: "date", required: true },
    { name: "endDate", label: "End date", type: "date", hint: "Leave empty while it is running. Orders up to 7 days after the end still count" },
    {
      name: "utmCampaign",
      label: "UTM campaign value",
      placeholder: "e.g. raya27",
      hint: "Use this exact value as utm_campaign in every link for the campaign. Orders whose last visit carried it are attributed",
    },
    { name: "discountCodes", label: "Discount codes", type: "tags", placeholder: "e.g. RAYA27, RAYAVIP", hint: "Codes as created in Shopify, comma-separated. Orders that used them are attributed" },
    { name: "channels", label: "Channels", type: "tags", placeholder: "e.g. instagram, tiktok, email, influencer", hint: "For reference and filtering" },
    {
      name: "bufferTagIds",
      label: "Buffer tags",
      type: "multiselect",
      options: tagOptions,
      placeholder: "No Buffer tags found on synced posts yet. Tag posts in Buffer, run a Buffer sync, then choose the tags here.",
      hint: "Synced posts with these tags are linked to the campaign (posts already linked elsewhere are left alone)",
    },
    { name: "objective", label: "Objective", type: "textarea", rows: 2, span: 2, placeholder: "What the campaign should achieve" },
    { name: "targetAudience", label: "Target audience", type: "textarea", rows: 2, span: 2 },
    { name: "notes", label: "Notes", type: "textarea", rows: 3, span: 2 },
  ];
}
