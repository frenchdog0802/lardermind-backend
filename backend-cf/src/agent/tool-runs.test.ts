import { describe, expect, it } from 'vitest';
import {
  cleanModelText,
  LeadingMetaStreamFilter,
  stripLeadingMeta,
} from './tool-runs';

describe('stripLeadingMeta', () => {
  it('strips English meta-reasoning about language/system/user', () => {
    expect(
      stripLeadingMeta(
        'The user is writing in Chinese, but the system\'s final "Reply language" line says English, so I\'ll reply in English. Here is your plan.',
      ),
    ).toBe('Here is your plan.');
    expect(
      stripLeadingMeta('The user writes in Chinese, but the reply language is set to English, so I\'ll answer in English.\n\nSure: 2 eggs.'),
    ).toBe('Sure: 2 eggs.');
  });

  it('strips Chinese meta-reasoning and narration', () => {
    expect(stripLeadingMeta('使用者用中文寫作，但回覆語言是英文。我會用英文回覆。\n\n這是你的食譜。')).toBe('這是你的食譜。');
    expect(stripLeadingMeta('我先確認偏好設定。你的鍋子在這裡。')).toBe('你的鍋子在這裡。');
    expect(stripLeadingMeta('系統的最後一行說英文。好的，已完成。')).toBe('好的，已完成。');
  });

  it('strips narration leaks', () => {
    expect(stripLeadingMeta('Traditional Chinese reply; units: 顆 → pcs.\n\n需要 2 顆蛋。')).toBe('需要 2 顆蛋。');
    expect(stripLeadingMeta("Let me check your preferences first. You have 3 eggs.")).toBe('You have 3 eggs.');
    expect(stripLeadingMeta("I'll look up your pantry. It is empty.")).toBe('It is empty.');
  });

  it('keeps normal text and only touches the opening', () => {
    expect(stripLeadingMeta('You have 3 eggs. Let me know if you want more.')).toBe('You have 3 eggs. Let me know if you want more.');
    expect(stripLeadingMeta('系統已儲存食譜。')).toBe('系統已儲存食譜。');
    expect(stripLeadingMeta('Here you go. The user guide is online.')).toBe('Here you go. The user guide is online.');
  });

  it('returns empty when everything is narration', () => {
    expect(stripLeadingMeta('Let me check your preferences first.')).toBe('');
  });

  it('cleanModelText also removes leaked notes', () => {
    expect(cleanModelText('<internal_notes>x</internal_notes>Let me check. Done.')).toBe('Done.');
  });
});

describe('LeadingMetaStreamFilter', () => {
  const run = (chunks: string[]) => {
    const f = new LeadingMetaStreamFilter();
    return chunks.map((c) => f.push(c)).join('') + f.flush();
  };

  it('holds back and drops a leading meta sentence split across chunks', () => {
    expect(run(['The user is ', 'writing in Chinese, so ', "I'll reply in English. ", 'Hello ', 'there!'])).toBe('Hello there!');
    expect(run(['使用者用中文', '寫作。我會用英文回覆。', '你好', '！'])).toBe('你好！');
  });

  it('passes ordinary text straight through without buffering', () => {
    const f = new LeadingMetaStreamFilter();
    expect(f.push('Hello ')).toBe('Hello ');
    expect(f.push('there')).toBe('there');
    expect(f.flush()).toBe('');
  });

  it('releases a held opening that turns out to be normal text', () => {
    expect(run(['I ', 'found 3 eggs.'])).toBe('I found 3 eggs.');
    expect(run(['The user guide ', 'is long.'])).toBe('The user guide is long.');
  });

  it('flush drops an all-narration reply', () => {
    expect(run(['Let me check ', 'your preferences first.'])).toBe('');
  });
});
