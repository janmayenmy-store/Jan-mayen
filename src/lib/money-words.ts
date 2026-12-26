/** Amounts in words for payment vouchers, the way Malaysian cheques and vouchers write them. */
const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function underThousand(n: number): string {
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const rest = n % 100;
  if (h) parts.push(`${ONES[h]} Hundred`);
  if (rest) {
    const words = rest < 20 ? ONES[rest] : `${TENS[Math.floor(rest / 10)]}${rest % 10 ? `-${ONES[rest % 10]}` : ""}`;
    parts.push(h ? `and ${words}` : words);
  }
  return parts.join(" ");
}

export function numberInWords(n: number): string {
  if (!Number.isFinite(n) || n < 0) throw new Error("numberInWords needs a whole number of zero or more");
  n = Math.floor(n);
  if (n === 0) return "Zero";
  const scales: [number, string][] = [
    [1_000_000_000, "Billion"],
    [1_000_000, "Million"],
    [1_000, "Thousand"],
  ];
  const parts: string[] = [];
  for (const [size, name] of scales) {
    if (n >= size) {
      parts.push(`${underThousand(Math.floor(n / size))} ${name}`);
      n %= size;
    }
  }
  if (n) parts.push(parts.length && n < 100 ? `and ${underThousand(n)}` : underThousand(n));
  return parts.join(" ");
}

/** e.g. 1250.5 → "Ringgit Malaysia One Thousand Two Hundred and Fifty and Sen Fifty Only". */
export function ringgitInWords(sen: number): string {
  const s = Math.round(sen);
  const rm = Math.floor(s / 100);
  const cents = s % 100;
  const ringgit = `Ringgit Malaysia ${numberInWords(rm)}`;
  return `${ringgit}${cents ? ` and Sen ${numberInWords(cents)}` : ""} Only`;
}
