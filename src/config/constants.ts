export const GRID_COLS = 36;
export const GRID_ROWS = 24;
export const CELL_SIZE_M = 100;

export const SCAN_DWELL_SEC = 30;
export const MIN_SEPARATION_M = 100;
export const MIN_RETURN_RESERVE_RATIO = 0.15;
export const HOLD_STEP_SEC = 10;
export const MAX_HOLD_SEC = 180;
export const SCORE_HORIZON_SEC = 1200;

export const SCORE_WEIGHTS = {
  coverage: 45,
  responsiveness: 30,
  makespan: 20,
  energy: 5,
} as const;

export const PRIORITY_WEIGHTS = { P1: 5, P2: 3, P3: 1 } as const;

export const PALETTE = {
  vellum: '#F6F5F0',
  ink: '#141517',
  contour: '#DCD8CC',
  water: '#97CCDB',
  action: '#F9662C',
  closure: '#D92D20',
  drones: {
    K01: '#1D5BFF',
    K02: '#00776B',
    K03: '#A45F00',
    K04: '#6D3CE8',
  },
} as const;
