import { describe, expect, it } from 'vitest';
import { mergeStreamedText } from './agent-loop';

describe('mergeStreamedText', () => {
  it('returns the final text when nothing was streamed', () => {
    expect(mergeStreamedText('', 'final')).toBe('final');
    expect(mergeStreamedText('  \n', 'final')).toBe('final');
  });
  it('keeps the final text when it already starts with the streamed text', () => {
    expect(mergeStreamedText('Hello', 'Hello there')).toBe('Hello there');
    expect(mergeStreamedText('Hello ', ' Hello there')).toBe(' Hello there');
  });
  it('does not duplicate the final text when it is the last streamed segment', () => {
    expect(mergeStreamedText('Checking...\n\nPlan ready', 'Plan ready')).toBe('Checking...\n\nPlan ready');
  });
  it('prepends streamed text joined by a blank line otherwise', () => {
    expect(mergeStreamedText('Checking...', 'Plan ready')).toBe('Checking...\n\nPlan ready');
  });
});
