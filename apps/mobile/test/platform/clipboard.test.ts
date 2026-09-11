/**
 * The download fallback used when the clipboard refuses an export. jsdom has no
 * object URLs at all, so createObjectURL/revokeObjectURL are installed for the
 * test and the anchor is observed through a click stub.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { downloadText } from '@/platform/clipboard';

interface Clicked {
  href: string;
  download: string;
  inDocument: boolean;
}

type ObjectUrlApi = Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>;

const restores: Array<() => void> = [];

/** Install object-URL support (jsdom ships none) and record what is revoked. */
function withObjectUrls(create: () => string): { revoked: string[] } {
  const target = URL as unknown as Partial<ObjectUrlApi>;
  const hadCreate = 'createObjectURL' in target;
  const hadRevoke = 'revokeObjectURL' in target;
  const revoked: string[] = [];
  target.createObjectURL = create;
  target.revokeObjectURL = (url: string): void => {
    revoked.push(url);
  };
  restores.push(() => {
    if (!hadCreate) delete target.createObjectURL;
    if (!hadRevoke) delete target.revokeObjectURL;
  });
  return { revoked };
}

function withAnchorClick(impl: (a: HTMLAnchorElement) => void): void {
  const original = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
    impl(this);
  };
  restores.push(() => {
    HTMLAnchorElement.prototype.click = original;
  });
}

afterEach(() => {
  for (const restore of restores.splice(0).reverse()) restore();
});

describe('downloadText', () => {
  it('clicks a detached-again anchor with the filename and revokes the object URL', async () => {
    const { revoked } = withObjectUrls(() => 'blob:allclear/1');
    const clicks: Clicked[] = [];
    withAnchorClick((a) =>
      clicks.push({
        href: a.getAttribute('href') ?? '',
        download: a.download,
        inDocument: document.body.contains(a),
      }),
    );

    await expect(downloadText('{"version":1}', 'boards.json')).resolves.toBe(true);
    expect(clicks).toEqual([
      { href: 'blob:allclear/1', download: 'boards.json', inDocument: true },
    ]);
    expect(revoked).toEqual(['blob:allclear/1']);
    // The anchor is not left behind in the document.
    expect(document.querySelector('a[download]')).toBeNull();
  });

  it('reports failure and still revokes when the click throws', async () => {
    const { revoked } = withObjectUrls(() => 'blob:allclear/2');
    withAnchorClick(() => {
      throw new Error('blocked');
    });

    await expect(downloadText('{}', 'boards.json')).resolves.toBe(false);
    expect(revoked).toEqual(['blob:allclear/2']);
  });

  it('reports failure when creating the object URL throws', async () => {
    withObjectUrls(() => {
      throw new Error('not implemented');
    });
    await expect(downloadText('{}', 'boards.json')).resolves.toBe(false);
  });

  it('reports failure where object URLs do not exist at all (jsdom, SSR)', async () => {
    await expect(downloadText('{}', 'boards.json')).resolves.toBe(false);
  });
});
