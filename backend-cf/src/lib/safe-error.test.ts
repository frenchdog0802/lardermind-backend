import { describe, expect, it } from 'vitest';
import {
  CHAT_REPLY_FAILED_MESSAGE,
  isInternalParseError,
  userSafeErrorMessage,
} from './safe-error';

describe('safe-error', () => {
  it('hides raw JSON parse errors', () => {
    const err = new Error('Unterminated string in JSON at position 27 (line 2 column 26)');
    expect(isInternalParseError(err)).toBe(true);
    expect(userSafeErrorMessage(err, 'x')).toBe(CHAT_REPLY_FAILED_MESSAGE);
    expect(userSafeErrorMessage(new SyntaxError('boom'), 'x')).toBe(CHAT_REPLY_FAILED_MESSAGE);
  });

  it('keeps ordinary messages', () => {
    expect(userSafeErrorMessage(new Error('Chat is not configured'), 'x')).toBe('Chat is not configured');
    expect(userSafeErrorMessage('weird', 'fallback')).toBe('fallback');
  });
});
