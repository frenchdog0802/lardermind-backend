import { describe, expect, it } from 'vitest';
import {
  cleanModelText,
  LeadingMetaStreamFilter,
  cleanModelSegments,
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

describe('language-switch and lookup narration', () => {
  it('strips the exact zh language-meta opener', () => {
    expect(
      stripLeadingMeta('先前的回覆用了英文,而您使用繁體中文,這點我該注意。\n\n番茄炒蛋：4 顆蛋、2 顆番茄。'),
    ).toBe('番茄炒蛋：4 顆蛋、2 顆番茄。');
    expect(
      stripLeadingMeta('先前的回覆用了英文，而您使用繁體中文，這點我該注意。番茄炒蛋：4 顆蛋。'),
    ).toBe('番茄炒蛋：4 顆蛋。');
  });
  it('strips English language-switch narration', () => {
    expect(stripLeadingMeta('Previous replies were in English. Here is the recipe: 4 eggs.')).toBe('Here is the recipe: 4 eggs.');
    expect(stripLeadingMeta('You wrote in Chinese, so switching to Chinese. 4 eggs.')).toBe('4 eggs.');
    expect(stripLeadingMeta('Switching to Chinese now. 4 eggs.')).toBe('4 eggs.');
    expect(stripLeadingMeta('Noted that you are writing in Chinese. 4 eggs.')).toBe('4 eggs.');
    expect(stripLeadingMeta('Previous replies were in English.')).toBe('');
  });
  it('keeps normal content', () => {
    expect(stripLeadingMeta('你有 3 顆蛋。')).toBe('你有 3 顆蛋。');
    expect(stripLeadingMeta('You have 3 eggs.')).toBe('You have 3 eggs.');
  });
  it('cleans approval-card messages, keeping the approval sentence', () => {
    expect(
      cleanModelSegments('Let me fetch the current recipe first so the scaled amounts are exact.\n\nI need your approval before making these changes.'),
    ).toBe('I need your approval before making these changes.');
    expect(
      cleanModelSegments('Now I\'ll read your preferences first.\n\n這些變更需要你先確認。'),
    ).toBe('這些變更需要你先確認。');
  });
  it('stream filter drops the zh language opener', () => {
    const f = new LeadingMetaStreamFilter();
    let out = f.push('先前的回覆用了英文,而您使用繁體中文,這點我該注意。');
    out += f.push('番茄炒蛋：4 顆蛋。');
    out += f.flush();
    expect(out.trim()).toBe('番茄炒蛋：4 顆蛋。');
  });
});
