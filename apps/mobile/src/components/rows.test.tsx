// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { derive } from '@/model';
import { input, mkBoard, mkHost, mkProblem, must, NOW } from '@/model/testing';
import type { BoardView, ProblemView } from '@/model/types';
import { BoardTile, InfraRow, ProblemRow } from './rows';

const tx = mkHost({
  hostid: 'h1',
  name: 'kxyz-tx-01',
  groups: ['KXYZ'],
  templates: ['Generic SNMP'],
});
const stl = mkHost({
  hostid: 'h2',
  name: 'kxyz-stl-01',
  groups: ['KXYZ'],
  templates: ['Generic SNMP'],
});

function views(hosts = [tx]): { problem: ProblemView; board: BoardView } {
  const d = derive(
    input({
      hosts,
      problems: [
        mkProblem({ eventid: '48213', name: 'Forward power 0 W', severity: 5, hosts: [tx] }),
      ],
      boards: [mkBoard({ id: 'kxyz', name: 'KXYZ', groups: ['KXYZ'] })],
      now: NOW,
    }),
  );
  return {
    problem: must(d.problemsById.get('48213'), 'problem view'),
    board: must(
      d.boards.find((b) => b.id === 'kxyz'),
      'board view',
    ),
  };
}

afterEach(cleanup);

describe('ProblemRow', () => {
  it('exposes one button named after the problem instead of a nested role="button"', () => {
    const onOpen = vi.fn();
    const onQuickAck = vi.fn();
    const { problem } = views();
    const { container } = render(
      <ProblemRow view={problem} variant="active" onOpen={onOpen} onQuickAck={onQuickAck} />,
    );

    // no ARIA-forbidden button-inside-button
    expect(container.querySelectorAll('[role="button"]')).toHaveLength(0);
    const row = container.querySelector('.problem-row');
    expect(row).toBeTruthy();
    expect(row?.getAttribute('role')).toBeNull();
    expect(row?.getAttribute('tabindex')).toBeNull();

    const open = screen.getByRole('button', { name: 'Forward power 0 W' });
    expect(open.tagName).toBe('BUTTON');
    expect(open.classList.contains('problem-row__open')).toBe(true);
    // the quick-ack button is a sibling, not a descendant
    const ack = screen.getByRole('button', { name: 'Acknowledge' });
    expect(open.contains(ack)).toBe(false);

    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onQuickAck).not.toHaveBeenCalled();

    fireEvent.click(ack);
    expect(onQuickAck).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('keeps keyboard activation on the open button', () => {
    const onOpen = vi.fn();
    const { problem } = views();
    render(<ProblemRow view={problem} variant="status" onOpen={onOpen} />);
    const open = screen.getByRole('button', { name: 'Forward power 0 W' });
    // jsdom does not synthesise click from keydown on a native button, so
    // assert the element type that gives us Enter/Space for free.
    expect(open.tagName).toBe('BUTTON');
    expect(open.getAttribute('type')).toBe('button');
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

/** A board whose rules match nothing - the state that used to read "OK · 0". */
function emptyBoard(): BoardView {
  const d = derive(
    input({
      hosts: [tx],
      problems: [],
      boards: [
        mkBoard({ id: 'kxyz', name: 'KXYZ', groups: ['KXYZ'] }),
        mkBoard({ id: 'spare', name: 'Spare rack', groups: ['Not a group'] }),
      ],
      now: NOW,
    }),
  );
  return must(
    d.boards.find((b) => b.id === 'spare'),
    'empty board view',
  );
}

describe('empty board', () => {
  it('reads "No hosts" rather than an all-clear status in the tile and the infra row', () => {
    const board = emptyBoard();
    expect(board.hosts).toHaveLength(0);
    // the model already knows; only the two row components used to ignore it
    expect(board.summary).toBe('No hosts match yet');

    const { unmount } = render(<BoardTile view={board} variant="status" onOpen={vi.fn()} />);
    expect(screen.getByText('No hosts')).toBeTruthy();
    expect(screen.queryByText(/^OK/)).toBeNull();
    unmount();

    render(<InfraRow view={board} onOpen={vi.fn()} onOpenHost={vi.fn()} />);
    expect(screen.getByText('No hosts')).toBeTruthy();
    expect(screen.queryByText('OK')).toBeNull();
  });
});

describe('BoardTile', () => {
  it('pluralises the host count', () => {
    const one = views([tx]);
    const { unmount } = render(<BoardTile view={one.board} variant="hosts" onOpen={vi.fn()} />);
    expect(screen.getByText('1 host')).toBeTruthy();
    unmount();

    const two = views([tx, stl]);
    render(<BoardTile view={two.board} variant="hosts" onOpen={vi.fn()} />);
    expect(screen.getByText('2 hosts')).toBeTruthy();
  });
});
