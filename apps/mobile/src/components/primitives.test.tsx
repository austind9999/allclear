// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SwitchRow } from './primitives';

afterEach(cleanup);

describe('SwitchRow', () => {
  it('mirrors the on state onto the visual track (styled off data-on)', () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <SwitchRow on={false} onChange={onChange} label="Escalate unacked Disaster" />,
    );

    const row = screen.getByRole('switch', { name: 'Escalate unacked Disaster' });
    expect(row.getAttribute('aria-checked')).toBe('false');
    const track = container.querySelector('.switch');
    expect(track?.getAttribute('data-on')).toBe('false');
    // the knob carries no inline positioning: the CSS owns both states now
    const knob = container.querySelector('.switch__knob');
    expect(knob?.getAttribute('style')).toBeNull();

    fireEvent.click(row);
    expect(onChange).toHaveBeenCalledWith(true);

    rerender(<SwitchRow on onChange={onChange} label="Escalate unacked Disaster" />);
    expect(container.querySelector('.switch')?.getAttribute('data-on')).toBe('true');
    expect(
      screen
        .getByRole('switch', { name: 'Escalate unacked Disaster' })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('renders the hint next to the label', () => {
    render(<SwitchRow on onChange={vi.fn()} label="Escalate" hint="Rings through quiet hours" />);
    expect(screen.getByText('Rings through quiet hours')).toBeTruthy();
  });
});
