/**
 * Input sanitization helpers for user-supplied free-text fields.
 *
 * React already escapes text nodes on render, so this is defense-in-depth for
 * stored text, PDF/print templates, WhatsApp exports, and CSV outputs:
 *  - removes `<script>` / `<style>` blocks and all HTML tags
 *  - strips HTML comment markers (so callers cannot forge `<!--ambua:meta -->` envelopes)
 *  - removes NUL bytes and non-printable control characters
 *  - enforces explicit maximum character lengths
 */

const SCRIPT_OR_STYLE_BLOCK = /<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi;
const HTML_COMMENT = /<!--[\s\S]*?-->|<!--|-->/g;
const HTML_TAG = /<\/?[a-zA-Z][^>]*>/g;
const UNSAFE_ANGLE_TAG = /<[^>]{0,200}>/g;
const CONTROL_CHARS_MULTILINE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const CONTROL_CHARS_SINGLE = /[\u0000-\u001F\u007F]+/g;

function clamp(text: string, maxLength?: number): string {
  if (typeof maxLength === "number" && maxLength > 0 && text.length > maxLength) {
    return text.slice(0, maxLength).trim();
  }
  return text.trim();
}

/**
 * Sanitizes multi-line free text (notes, descriptions, SMS bodies, reasons).
 * Preserves newlines and tabs while stripping HTML, script/style blocks,
 * HTML comments, and control characters.
 */
export function sanitizeMultilineText(
  value: string | null | undefined,
  maxLength = 2000
): string {
  if (!value) return "";
  const cleaned = String(value)
    .replace(/\r\n?/g, "\n")
    .replace(SCRIPT_OR_STYLE_BLOCK, "")
    .replace(HTML_COMMENT, "")
    .replace(HTML_TAG, "")
    .replace(UNSAFE_ANGLE_TAG, "")
    .replace(/<!--|-->/g, "")
    .replace(/ambua:meta/gi, "")
    .replace(CONTROL_CHARS_MULTILINE, "");
  return clamp(cleaned, maxLength);
}

/**
 * Sanitizes single-line plain text (names, titles, labels, short codes).
 * Collapses control characters and line breaks to single spaces.
 */
export function sanitizePlainLine(
  value: string | null | undefined,
  maxLength = 200
): string {
  if (!value) return "";
  const cleaned = String(value)
    .replace(SCRIPT_OR_STYLE_BLOCK, "")
    .replace(HTML_COMMENT, "")
    .replace(HTML_TAG, "")
    .replace(UNSAFE_ANGLE_TAG, "")
    .replace(/<!--|-->/g, "")
    .replace(/ambua:meta/gi, "")
    .replace(CONTROL_CHARS_SINGLE, " ")
    .replace(/\s+/g, " ");
  return clamp(cleaned, maxLength);
}

/**
 * General alias for stripping HTML tags and bounding free text length.
 */
export function stripHtml(
  value: string | null | undefined,
  maxLength = 2000
): string {
  return sanitizeMultilineText(value, maxLength);
}
