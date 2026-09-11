import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// read the stylesheet as text: Vite rewrites `new URL('./x.css', import.meta.url)`
// into an asset URL, and vitest stubs `?raw` CSS imports to an empty string
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '..', 'styles', 'components.css'), 'utf8');

/**
 * Chips look 34px tall but carry a 44px hit overlay (`.chip::after`). jsdom does
 * no layout, so the geometry is asserted against the stylesheet itself: the row
 * pitch inside `.chips` has to be at least as tall as that overlay, otherwise
 * overlays from neighbouring rows overlap and the later chip in the DOM wins the
 * hit test - which silently shrinks every chip's real target back to the pitch.
 */
const MIN_TAP_TARGET_PX = 44;

const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

function block(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(withoutComments);
  if (!match?.[1]) throw new Error(`rule ${selector} not found in components.css`);
  return match[1];
}

function px(selector: string, property: string): number {
  const match = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*(-?[\\d.]+)px`).exec(block(selector));
  if (!match?.[1]) throw new Error(`${selector} has no ${property} in px`);
  return Number(match[1]);
}

describe('chip hit area', () => {
  const chipHeight = px('.chip', 'min-height');
  // `inset: -5px 0` - the vertical bleed is the first value, repeated top and bottom
  const verticalBleed = Math.abs(px('.chip::after', 'inset'));
  const overlayHeight = chipHeight + verticalBleed * 2;

  it('extends each chip to a 44px tap target', () => {
    expect(overlayHeight).toBeGreaterThanOrEqual(MIN_TAP_TARGET_PX);
  });

  it('spaces wrapped rows so neighbouring overlays never overlap', () => {
    const rowPitch = chipHeight + px('.chips', 'row-gap');
    expect(rowPitch).toBeGreaterThanOrEqual(overlayHeight);
  });

  it('keeps the horizontal rhythm of the design (6px between chips)', () => {
    expect(px('.chips', 'column-gap')).toBe(6);
  });
});
