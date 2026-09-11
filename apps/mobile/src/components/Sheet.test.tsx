// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Sheet } from './Sheet';

afterEach(cleanup);

function Harness({ open }: { open: boolean }) {
  return (
    <>
      <button type="button">Suppress</button>
      <Sheet open={open} onClose={vi.fn()} label="Suppress problem">
        <button type="button">1 hour</button>
      </Sheet>
    </>
  );
}

describe('Sheet focus management', () => {
  it('moves focus into the panel on open and restores it on close', () => {
    const { rerender } = render(<Harness open={false} />);
    const opener = screen.getByRole('button', { name: 'Suppress' });
    opener.focus();
    expect(document.activeElement).toBe(opener);

    rerender(<Harness open />);
    const panel = screen.getByRole('dialog', { name: 'Suppress problem' });
    expect(panel.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(panel);

    rerender(<Harness open={false} />);
    expect(document.activeElement).toBe(opener);
  });

  it('does not steal focus while closed and still closes on Escape', () => {
    const onClose = vi.fn();
    const { container } = render(
      <Sheet open={false} onClose={onClose} label="Assign problem">
        <button type="button">Ada Dawson</button>
      </Sheet>,
    );
    expect(document.activeElement).toBe(document.body);
    expect(container.querySelector('.sheet-panel')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    cleanup();
    render(
      <Sheet open onClose={onClose} label="Assign problem">
        <button type="button">Ada Dawson</button>
      </Sheet>,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
