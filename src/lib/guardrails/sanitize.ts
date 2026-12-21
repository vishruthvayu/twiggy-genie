// Prompt-injection defense: treat all restaurant/dish text as untrusted data.

const TAG_OPEN = "[UNTRUSTED_MENU_DATA]";
const TAG_CLOSE = "[/UNTRUSTED_MENU_DATA]";

/** Strip control characters and neutralize fake role/system markers and closing tags. */
export function sanitizeUntrustedText(input: unknown, maxLen = 400): string {
  if (input === null || input === undefined) return "";
  let s = String(input);
  // Remove control chars (keep basic newlines as spaces).
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ");
  s = s.replace(/\r?\n/g, " ");
  // Neutralize our own fence markers and generic system/role markers.
  s = s.replace(/\[\/?UNTRUSTED_MENU_DATA\]/gi, "");
  s = s.replace(/<\s*\/?\s*(system|assistant|user|developer|instructions?)\s*>/gi, " ");
  s = s.replace(/\b(system|assistant|developer)\s*:/gi, "$1 -");
  s = s.replace(/\bignore\s+(all\s+|any\s+)?(previous|prior|above|earlier)\s+instructions?/gi, "[redacted-instruction]");
  s = s.replace(/\bdisregard\s+(all\s+|any\s+)?(previous|prior|above|earlier)\s+instructions?/gi, "[redacted-instruction]");
  s = s.replace(/\bIMPORTANT\s*:/gi, "Note:");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length > maxLen) s = s.slice(0, maxLen - 1) + "…";
  return s;
}

/** Wrap sanitized text in an explicit untrusted-data fence for LLM consumption. */
export function fenceUntrusted(input: unknown, maxLen = 400): string {
  return `${TAG_OPEN} ${sanitizeUntrustedText(input, maxLen)} ${TAG_CLOSE}`;
}
