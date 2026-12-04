/**
 * Stable code + friendly text for internal failures (malformed model/provider
 * JSON, etc.) so raw parser messages never reach end users. Clients localize
 * by `code`; `message` is an English fallback.
 */
export const CHAT_REPLY_FAILED_CODE = 'chat_reply_failed';
export const CHAT_REPLY_FAILED_MESSAGE =
  'I had trouble generating that reply. Please try again.';

const INTERNAL_PARSE_ERROR =
  /unterminated string|unexpected (token|end of json|non-whitespace)|in json at position|is not valid json|expected .* in json|json\.parse|syntaxerror/i;

export function isInternalParseError(error: unknown): boolean {
  if (error instanceof SyntaxError) return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return INTERNAL_PARSE_ERROR.test(message);
}

/** User-safe message for an unexpected error; raw parser errors are replaced. */
export function userSafeErrorMessage(error: unknown, fallback: string): string {
  if (isInternalParseError(error)) return CHAT_REPLY_FAILED_MESSAGE;
  return error instanceof Error && error.message ? error.message : fallback;
}
