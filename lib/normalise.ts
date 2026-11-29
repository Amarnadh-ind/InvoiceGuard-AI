// Normalisation used for duplicate detection. Pure functions, unit tested.
export function vendorKey(name: string | null | undefined): string {
  if (!name) return "";
  return name
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/\b(ltd|limited|plc|llp|llc|inc|co|company|the)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}

// "INV-0042", "inv 42", "Invoice No. 00042" -> "42"
export function numberKey(num: string | null | undefined): string {
  if (!num) return "";
  let s = num.toUpperCase().replace(/[^A-Z0-9]/g, "");
  s = s.replace(/^(INVOICE|INV|NO|NUM|NUMBER|REF)+/, "");
  s = s.replace(/^0+(?=\d)/, "");
  return s;
}

export function daysBetween(a: string, b: string): number {
  return Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);
}
