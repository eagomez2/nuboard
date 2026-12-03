import { describe, expect, it } from 'vitest';
import { fromRegexText, hasFilterSyntax, keyFilter, splitMarked } from '../src/lib/keyfilter';

const keys = [
  'config.optim.lr',
  'config.optim.name',
  'config.generator.config.weighted_sir_db.edge.min',
  'config.generator.config.weighted_sir_db.edge.max',
  'config.logging.debug',
  'last.train/loss',
];
const pick = (text: string, opts = {}) => keys.filter((k) => keyFilter(text, opts).test(k));

describe('settings key filter', () => {
  it('matches substrings ignoring case, and ANDs terms', () => {
    expect(pick('EDGE.min')).toEqual(['config.generator.config.weighted_sir_db.edge.min']);
    expect(pick('optim lr')).toEqual(['config.optim.lr']);
    expect(pick('')).toEqual(keys);
  });

  it('treats text in slashes, or every term with the regex toggle, as a regular expression', () => {
    expect(pick('/^config\\.generator\\..*\\.(min|max)$/')).toHaveLength(2);
    expect(pick('/optim\\.(lr|name)$/')).toEqual(['config.optim.lr', 'config.optim.name']);
    expect(pick('^last\\.', { regex: true })).toEqual(['last.train/loss']);
    expect(pick('a.b')).toEqual([]); // plain text: the dot is literal
  });

  it('excludes with a leading !', () => {
    expect(pick('config !generator !logging')).toEqual(['config.optim.lr', 'config.optim.name']);
    expect(pick('!/^config/')).toEqual(['last.train/loss']);
  });

  it('matches values only when asked', () => {
    expect(keyFilter('adamw').test('config.optim.name', ['adamw'])).toBe(false);
    expect(keyFilter('adamw', { values: true }).test('config.optim.name', ['adamw', 'sgd'])).toBe(true);
  });

  it('reports an invalid regex and lets everything pass', () => {
    const f = keyFilter('/(unclosed/');
    expect(f.error).toBeTruthy();
    expect(keys.every((k) => f.test(k))).toBe(true);
  });

  it('highlights what the including terms match', () => {
    const f = keyFilter('optim !name /l.$/');
    expect(f.highlight('config.optim.lr')).toEqual([
      [7, 12],
      [13, 15],
    ]);
    expect(splitMarked('config.optim.lr', f.highlight('config.optim.lr'))).toEqual([
      { text: 'config.', mark: false },
      { text: 'optim', mark: true },
      { text: '.', mark: false },
      { text: 'lr', mark: true },
    ]);
  });
});

describe('hasFilterSyntax', () => {
  it('tells keyFilter text (/regex/, !exclude) from a plain or glob pattern', () => {
    expect(hasFilterSyntax('/\\.pth$/')).toBe(true);
    expect(hasFilterSyntax('!.yaml')).toBe(true);
    expect(hasFilterSyntax('ckpt /best.*/')).toBe(true);
    expect(hasFilterSyntax('/a b*/')).toBe(true);
    expect(hasFilterSyntax('checkpoints/*/best_*.pth')).toBe(false);
    expect(hasFilterSyntax('/checkpoints/*.pth')).toBe(false);
    expect(hasFilterSyntax('config')).toBe(false);
  });
});

describe('the Columns and Files filters', () => {
  // RunTable's column filter and FilesView's file and tensor filters go through keyFilter
  const cols = ['config.optim.lr', 'config.seed', 'metric:val/loss', 'field:verdict'];
  const show = (text: string) => cols.filter((c) => keyFilter(text).test(c));
  it('take words, /regex/ and !exclude like every other filter', () => {
    expect(show('OPTIM')).toEqual(['config.optim.lr']);
    expect(show('config !seed')).toEqual(['config.optim.lr']);
    expect(show('/^(metric|field):/')).toEqual(['metric:val/loss', 'field:verdict']);
    expect(show('  ')).toEqual(cols);
  });
});

describe('fromRegexText, for old Charts and Media filter links', () => {
  it('wraps each term that uses a regex character, a dot included', () => {
    expect(fromRegexText('^eval/samples$')).toBe('/^eval/samples$/');
    expect(fromRegexText('loss|acc')).toBe('/loss|acc/');
    expect(fromRegexText('acc.c')).toBe('/acc.c/');
    expect(fromRegexText('val !^train')).toBe('val !/^train/');
  });
  it('keeps plain words and slashed text', () => {
    for (const t of ['', 'val/acc', '/^val/', '!/x|y/', 'lr=3e-4']) expect(fromRegexText(t)).toBe(t);
  });
  it('keeps text that is not a valid regex, as the old box matched it as plain text', () => {
    expect(fromRegexText('acc(')).toBe('acc(');
  });
  it('matches the same keys as the old regex did', () => {
    const keys = ['eval/samples', 'eval/samples_2', 'train/samples', 'accxc'];
    const f = keyFilter(fromRegexText('^eval/samples$'));
    expect(keys.filter((k) => f.test(k))).toEqual(['eval/samples']);
    expect(keys.filter((k) => keyFilter(fromRegexText('acc.c')).test(k))).toEqual(['accxc']);
  });
});
