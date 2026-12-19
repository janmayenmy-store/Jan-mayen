export function segmentTone(segment: string | null): "positive" | "info" | "caution" | "negative" | "neutral" {
  switch (segment) {
    case "VIP":
    case "High-value":
      return "positive";
    case "Returning":
    case "New":
      return "info";
    case "At-risk":
      return "caution";
    case "Inactive":
      return "negative";
    default:
      return "neutral";
  }
}
