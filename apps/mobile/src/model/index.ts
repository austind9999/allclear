/**
 * Roll-up model - pure functions over Zabbix data + user boards/kinds.
 *
 * The screens and the store import from here. Implementation lives in:
 *  - kinds.ts    device kind from "<host name> <template names>" (first regex wins)
 *  - boards.ts   host → board assignment, defaults, boards.json import/export
 *  - derive.ts   derive(): host/board/problem views, headline, counts, timeline
 *  - search.ts   instant host search
 *  - format.ts   relative ages, clock times, durations, names
 *  - capabilities.ts  what a given Zabbix version supports
 *
 * Nothing here is org-specific: boards and kinds are user data.
 */
export * from './types';
export * from './severity';

// kinds
export { DEFAULT_KINDS, compileKinds, kindHaystack, kindOf, kindOrder, toCompiled } from './kinds';
export type { CompiledKind } from './kinds';

// boards
export {
  assignBoards,
  assignHost,
  boardId,
  boardsPerGroup,
  newBoard,
  parseBoardsFile,
  prepareBoards,
  safeRegex,
  serializeBoards,
} from './boards';
export type { BoardAssignment, PreparedBoards } from './boards';

// derivation
export {
  OPEN_ENDED_SECONDS,
  derive,
  isCounted,
  latestAssignee,
  maintenanceLabelFor,
  maintenanceTillFromSuppressions,
  maintenanceTillOf,
  parseAssignment,
  tallySystems,
} from './derive';

// search
export { searchHosts } from './search';

// server capabilities
export { supportsManualSuppress } from './capabilities';

// formatting
export {
  clockHM,
  durationLabel,
  firstName,
  initials,
  relAge,
  shortName,
  startOfToday,
  tomorrowAt,
  untilHint,
} from './format';
