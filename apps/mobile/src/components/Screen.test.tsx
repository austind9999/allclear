// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import Screen from './Screen';

afterEach(cleanup);

const THRESHOLD = 70;

/** jsdom leaves scrollTop at 0 and read-only-ish; set it explicitly. */
function setScrollTop(el: HTMLElement, value: number): void {
  Object.defineProperty(el, 'scrollTop', { value, configurable: true, writable: true });
}

const touch = (y: number) => ({ touches: [{ clientY: y }] });

function renderScreen(onRefresh = vi.fn()) {
  render(
    <Screen onRefresh={onRefresh} label="Problems">
      <div>a problem</div>
    </Screen>,
  );
  return { main: screen.getByRole('main', { name: 'Problems' }), onRefresh };
}

const indicator = () => screen.queryByText(/refresh/i);

// iOS scrolls the nearest scroll view to the top when the status bar is tapped.
// Here that is the webview's own scroll view, which never moves, so Capacitor's
// `statusTap` event has to be handled or the gesture does nothing.
describe('Screen status bar tap', () => {
  it('returns the list to the top', () => {
    const { main } = renderScreen();
    setScrollTop(main, 900);
    const scrollTo = vi.fn();
    main.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];

    window.dispatchEvent(new Event('statusTap'));
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
  });

  it('does nothing when the list is already at the top', () => {
    const { main } = renderScreen();
    setScrollTop(main, 0);
    const scrollTo = vi.fn();
    main.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];

    window.dispatchEvent(new Event('statusTap'));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('stops listening once the screen is gone', () => {
    const { main } = renderScreen();
    setScrollTop(main, 900);
    const scrollTo = vi.fn();
    main.scrollTo = scrollTo as unknown as HTMLElement['scrollTo'];

    cleanup();
    window.dispatchEvent(new Event('statusTap'));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe('Screen pull-to-refresh gesture', () => {
  it('leaves an upward drag alone: no indicator, no refresh', async () => {
    const { main, onRefresh } = renderScreen();

    fireEvent.touchStart(main, touch(600));
    fireEvent.touchMove(main, touch(500));
    fireEvent.touchMove(main, touch(300));
    expect(indicator()).toBeNull();

    await act(async () => {
      fireEvent.touchEnd(main);
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('refreshes on a downward drag past the threshold', async () => {
    const { main, onRefresh } = renderScreen();

    fireEvent.touchStart(main, touch(100));
    fireEvent.touchMove(main, touch(100 + THRESHOLD + 10));
    expect(indicator()).not.toBeNull();

    await act(async () => {
      fireEvent.touchEnd(main);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('ignores a downward drag that never reaches the threshold', async () => {
    const { main, onRefresh } = renderScreen();

    fireEvent.touchStart(main, touch(100));
    fireEvent.touchMove(main, touch(140));

    await act(async () => {
      fireEvent.touchEnd(main);
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('stands down for the rest of a gesture that turns upward', async () => {
    const { main, onRefresh } = renderScreen();

    fireEvent.touchStart(main, touch(300));
    fireEvent.touchMove(main, touch(320)); // a little down
    fireEvent.touchMove(main, touch(280)); // then up - this is a scroll
    fireEvent.touchMove(main, touch(300 + THRESHOLD + 10)); // back down, far
    expect(indicator()).toBeNull();

    await act(async () => {
      fireEvent.touchEnd(main);
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('never pulls when the list is not at the top', async () => {
    const { main, onRefresh } = renderScreen();
    setScrollTop(main, 400);

    fireEvent.touchStart(main, touch(100));
    fireEvent.touchMove(main, touch(100 + THRESHOLD + 50));
    expect(indicator()).toBeNull();

    await act(async () => {
      fireEvent.touchEnd(main);
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });

  // iOS sends touchcancel, not touchend, once WebKit takes the gesture over
  // for scrolling. Without this the indicator stays on screen for good and the
  // stale start point leaks into the next gesture.
  it('clears the indicator on touchcancel without refreshing', async () => {
    const { main, onRefresh } = renderScreen();

    fireEvent.touchStart(main, touch(100));
    fireEvent.touchMove(main, touch(100 + THRESHOLD + 10));
    expect(indicator()).not.toBeNull();

    await act(async () => {
      fireEvent.touchCancel(main);
    });
    expect(indicator()).toBeNull();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('does not carry a cancelled gesture into the next one', async () => {
    const { main, onRefresh } = renderScreen();

    fireEvent.touchStart(main, touch(100));
    fireEvent.touchMove(main, touch(100 + THRESHOLD + 10));
    fireEvent.touchCancel(main);

    // A fresh upward drag must not be read against the cancelled start point.
    fireEvent.touchStart(main, touch(600));
    fireEvent.touchMove(main, touch(400));
    expect(indicator()).toBeNull();

    await act(async () => {
      fireEvent.touchEnd(main);
    });
    expect(onRefresh).not.toHaveBeenCalled();
  });
});
