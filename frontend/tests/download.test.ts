import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveFile } from '../src/lib/download';

// a stand-in for the few DOM and URL calls saveFile makes (the tests run in node)
let clicked: { href: string; download: string; inDocument: boolean }[] = [];
let revoked: string[] = [];
let body: Set<object>;

beforeEach(() => {
  clicked = [];
  revoked = [];
  body = new Set();
  vi.useFakeTimers();
  vi.stubGlobal('document', {
    body: { appendChild: (el: object) => body.add(el) },
    createElement: () => {
      const a = {
        href: '',
        download: '',
        click: () => clicked.push({ href: a.href, download: a.download, inDocument: body.has(a) }),
        remove: () => body.delete(a),
      };
      return a;
    },
  });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => void revoked.push(u));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('saveFile', () => {
  it('clicks a link in the document, then revokes a blob URL after the delay', () => {
    saveFile(new Blob(['hi']), 'a.txt', 500);
    expect(clicked).toEqual([{ href: 'blob:x', download: 'a.txt', inDocument: true }]);
    expect(body.size).toBe(0);
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(500);
    expect(revoked).toEqual(['blob:x']);
  });

  it('uses a URL as it is and never revokes it', () => {
    saveFile('data:image/png;base64,AA', 'a.png');
    expect(clicked).toEqual([{ href: 'data:image/png;base64,AA', download: 'a.png', inDocument: true }]);
    vi.advanceTimersByTime(60000);
    expect(revoked).toEqual([]);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
