import { describe, expect, it } from 'vitest';
import { chartMetric, defaultStat, fmtTally, fmtXParts, fmtXValue, tailName } from '../src/lib/format';
import { makeZone } from '../src/lib/tz';

describe('tailName', () => {
  it('keeps short names and cuts long ones from the start, at a slash when it can', () => {
    expect(tailName('val/acc', 20)).toBe('val/acc');
    expect(tailName('timing/callbacks/EarlyStopping.on_val_end', 28)).toBe('…/EarlyStopping.on_val_end');
    expect(tailName('a_very_long_metric_name_without_slashes', 12)).toBe('…out_slashes');
    expect(tailName('timing/callbacks/EarlyStopping.on_val_end', 28).length).toBeLessThanOrEqual(28);
  });
});

describe('chartMetric', () => {
  it('prefers a loss among the scalars most runs logged', () => {
    expect(
      chartMetric([
        { name: 'acc', runs: 10 },
        { name: 'train/loss', runs: 10 },
      ]),
    ).toBe('train/loss');
  });
  it('skips a loss that only a few runs logged', () => {
    const counts = [
      { name: 'loss', runs: 3 },
      { name: 'train/loss', runs: 57 },
      { name: 'lr', runs: 60 },
    ];
    expect(chartMetric(counts)).toBe('train/loss');
  });
  it('takes the most logged scalar when no loss is common', () => {
    expect(
      chartMetric([
        { name: 'loss', runs: 1 },
        { name: 'acc', runs: 9 },
        { name: 'f1', runs: 10 },
      ]),
    ).toBe('f1');
  });
  it('takes a scalar the newest run logged', () => {
    const counts = [
      { name: 'loss', runs: 4 },
      { name: 'train/loss', runs: 4 },
      { name: 'acc', runs: 7 },
    ];
    expect(chartMetric(counts)).toBe('loss');
    expect(chartMetric(counts, ['train/loss', 'acc'])).toBe('train/loss');
    expect(chartMetric(counts, ['other'])).toBe('loss'); // nothing shared: as without it
  });
  it('is empty without scalars', () => {
    expect(chartMetric([])).toBe('');
  });
});

describe('defaultStat', () => {
  it('guesses lower is better from whole words of the name', () => {
    for (const m of [
      'loss',
      'train/loss',
      'val_loss',
      'valLoss',
      'logloss',
      'eval/LibriNoisy/WordErrorRate',
      'val/wer',
      'test/cer',
      'runtime',
      'step_time',
      'latency_ms',
      'nll',
      'rmse',
      'ppl',
      'err',
      'val/error',
      'val/top1err',
      'top5err',
      '1err',
    ])
      expect(defaultStat(m), m).toBe('min');
  });
  it('does not match inside other words', () => {
    for (const m of [
      'val/answer_acc',
      'power',
      'lower_bound',
      'uncertainty',
      'val/acc',
      'si_sdr',
      'f1',
      'timestamp_count',
    ])
      expect(defaultStat(m), m).toBe('max');
  });
});

describe('fmtXValue', () => {
  const utc = makeZone({ offset: 0 });
  it('writes a chart x value by kind', () => {
    expect(fmtXValue('step', 1200.4, utc)).toBe(`Step ${(1200).toLocaleString()}`);
    expect(fmtXValue('relative', 90, utc)).toBe('1m 30s');
    expect(fmtXValue('metric:tokens', 12345, utc)).toBe('tokens 12.3k');
    expect(fmtXParts('metric:tokens', 12345, utc)).toEqual({ name: 'tokens', value: '12.3k' });
    expect(fmtXParts('time', 0, utc).name).toBe('');
    expect(fmtXValue('time', 0, utc)).toContain('1970');
    expect(fmtXParts('time', 0, utc, true).value).not.toContain('1970');
  });
});

describe('fmtTally', () => {
  it('keeps whole counts and gives smoothed ones one decimal', () => {
    expect(fmtTally(3)).toBe('3');
    expect(fmtTally(2.25)).toBe('2.3');
  });
});
