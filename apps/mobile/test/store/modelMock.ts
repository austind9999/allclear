/**
 * Minimal implementations of the model functions the store calls, so store
 * tests do not depend on the model package being finished (or on its exact
 * output). Used as `vi.mock('@/model', ...)` overrides on top of the real module.
 */
import type { HostGroup } from '@allclear/zabbix-client';
import type { Board } from '@/model/types';

export const modelOverrides = {
  startOfToday: (now: number): number => now - (now % 86_400),
  boardsPerGroup: (groups: HostGroup[]): Board[] =>
    groups.map((g) => ({
      id: `g:${g.name}`,
      name: g.name,
      groups: [g.name],
      kinds: [],
      air: false,
    })),
  newBoard: (id: string, name = 'New board'): Board => ({
    id,
    name,
    groups: [],
    kinds: [],
    air: false,
  }),
  boardId: (seed: string): string => seed,
  serializeBoards: (boards: Board[]): string => JSON.stringify({ version: 1, boards }, null, 2),
  parseBoardsFile: (json: string): Board[] => {
    const v = JSON.parse(json) as { boards?: Board[] } | Board[];
    const list = Array.isArray(v) ? v : v.boards;
    if (!Array.isArray(list)) throw new Error('Not a boards file');
    return list;
  },
  kindOf: (): string => 'Other',
  assignBoards: (): Map<string, { boardId: string; byPattern: boolean }> => new Map(),
};
