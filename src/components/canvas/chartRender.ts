import {
  CELL_SIZE_M,
  GRID_COLS,
  GRID_ROWS,
  MIN_SEPARATION_M,
  PALETTE,
  SCAN_DWELL_SEC,
} from '../../config/constants';
import { getDronePositionAtTime } from '../../engine/deconfliction';
import {
  formatClockMMSS,
  formatSignedDelta,
  type PlanDiffSummary,
  type TaskHandoffRow,
} from '../../state/diff';
import type { MissionStoreState } from '../../state/missionStore';
import type {
  ConflictRecord,
  DroneId,
  DronePlan,
  DroneSpec,
  GridCoord,
  MissionPlanResult,
  MissionTask,
  NoFlyZone,
  SensorType,
} from '../../types/kestrel';

export const ROUTE_ANIM_DURATION_MS = 650;
export const ROUTE_ANIM_STAGGER_MS = 60;

export interface ChartTransform {
  width: number;
  height: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  gridToPx: (coord: GridCoord) => { x: number; y: number };
  pxToGrid: (px: number, py: number) => GridCoord;
  pxToGridFloat: (px: number, py: number) => GridCoord;
}

export interface ZonePreview {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

export interface ChartRenderInput {
  state: MissionStoreState;
  activePlan: MissionPlanResult;
  priorPlan: MissionPlanResult | null;
  diff: PlanDiffSummary;
  completedTaskIds: Set<string>;
  transform: ChartTransform;
  routeAnimElapsedMs: number;
  reducedMotion: boolean;
  clockMs: number;
  hoverCell: GridCoord | null;
  hoverDroneId: DroneId | null;
  hoverTaskId: string | null;
  hoverConflictId: string | null;
  hoverZoneId: string | null;
  zonePreview: ZonePreview | null;
}

const FONT_MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace";
const FONT_SANS = "'Inter', system-ui, -apple-system, sans-serif";

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

// Cached procedural warm drafting paper-grain pattern (2–3% contrast)
let paperPatternCache: CanvasPattern | null | undefined;
function getPaperPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (paperPatternCache !== undefined) return paperPatternCache;
  try {
    const tile = document.createElement('canvas');
    tile.width = 128;
    tile.height = 128;
    const tctx = tile.getContext('2d');
    if (!tctx) {
      paperPatternCache = null;
      return null;
    }
    const img = tctx.createImageData(128, 128);
    let seed = 133791;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < img.data.length; i += 4) {
      const n = rand();
      // Subtle warm dark/light fiber speckle (~2.5% alpha)
      if (n > 0.62) {
        img.data[i] = 20;
        img.data[i + 1] = 21;
        img.data[i + 2] = 23;
        img.data[i + 3] = Math.round((n - 0.62) * 18);
      } else if (n < 0.25) {
        img.data[i] = 255;
        img.data[i + 1] = 253;
        img.data[i + 2] = 247;
        img.data[i + 3] = Math.round((0.25 - n) * 26);
      } else {
        img.data[i + 3] = 0;
      }
    }
    tctx.putImageData(img, 0, 0);
    paperPatternCache = ctx.createPattern(tile, 'repeat');
    return paperPatternCache;
  } catch {
    paperPatternCache = null;
    return null;
  }
}

export function computeChartTransform(width: number, height: number): ChartTransform {
  const safeW = Math.max(width, 280);
  const safeH = Math.max(height, 240);
  const isMobile = safeW < 640;

  const padLeft = isMobile ? 26 : 56;
  const padRight = isMobile ? 24 : 48;
  const padTop = isMobile ? 108 : 96;
  const padBottom = isMobile ? 130 : 124;

  const availW = Math.max(120, safeW - padLeft - padRight);
  const availH = Math.max(120, safeH - padTop - padBottom);

  const scale = Math.min(availW / GRID_COLS, availH / GRID_ROWS);
  const gridPixelW = GRID_COLS * scale;
  const gridPixelH = GRID_ROWS * scale;

  const offsetX = padLeft + (availW - gridPixelW) / 2;
  const offsetY = padTop + (availH - gridPixelH) / 2;

  const gridToPx = (coord: GridCoord) => ({
    x: offsetX + (coord.x + 0.5) * scale,
    y: offsetY + (coord.y + 0.5) * scale,
  });

  const pxToGridFloat = (px: number, py: number) => ({
    x: (px - offsetX) / scale - 0.5,
    y: (py - offsetY) / scale - 0.5,
  });

  const pxToGrid = (px: number, py: number): GridCoord => {
    const f = pxToGridFloat(px, py);
    return {
      x: clamp(Math.round(f.x), 0, GRID_COLS - 1),
      y: clamp(Math.round(f.y), 0, GRID_ROWS - 1),
    };
  };

  return { width: safeW, height: safeH, scale, offsetX, offsetY, gridToPx, pxToGrid, pxToGridFloat };
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  text: string,
  opts: {
    bg: string;
    fg: string;
    border?: string;
    font?: string;
    padX?: number;
    padY?: number;
    radius?: number;
    align?: 'center' | 'left' | 'right';
    shadow?: boolean;
  },
) {
  ctx.save();
  ctx.font = opts.font ?? `600 10px ${FONT_MONO}`;
  const metrics = ctx.measureText(text);
  const padX = opts.padX ?? 6;
  const padY = opts.padY ?? 3;
  const h = 14 + (padY - 3) * 2;
  const w = Math.ceil(metrics.width) + padX * 2;
  let x = cx - w / 2;
  if (opts.align === 'left') x = cx;
  else if (opts.align === 'right') x = cx - w;
  const y = cy - h / 2;

  if (opts.shadow) {
    ctx.shadowColor = 'rgba(20, 21, 23, 0.14)';
    ctx.shadowBlur = 7;
    ctx.shadowOffsetY = 2;
  }

  roundedRectPath(ctx, x, y, w, h, opts.radius ?? 4);
  ctx.fillStyle = opts.bg;
  ctx.fill();

  ctx.shadowColor = 'transparent';
  if (opts.border) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = opts.border;
    ctx.stroke();
  }

  ctx.fillStyle = opts.fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + w / 2, y + h / 2 + 0.5);
  ctx.restore();
  return { x, y, w, h };
}

function drawLabelPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  opts?: { font?: string; fill?: string; align?: 'left' | 'center' | 'right'; isCompact?: boolean },
) {
  drawPill(ctx, x, y, text, {
    bg: 'rgba(246, 245, 240, 0.90)',
    fg: opts?.fill ?? PALETTE.ink,
    border: 'rgba(20, 21, 23, 0.08)',
    font: opts?.font ?? `600 ${opts?.isCompact ? 9.5 : 10.5}px ${FONT_SANS}`,
    padX: opts?.isCompact ? 4 : 5,
    padY: opts?.isCompact ? 1.5 : 2,
    radius: 4,
    align: opts?.align ?? 'center',
  });
}

function formatCompactDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${String(rem).padStart(2, '0')}s`;
}

function pointInZone(pt: GridCoord, z: NoFlyZone): boolean {
  return pt.x >= z.xMin - 0.5 && pt.x <= z.xMax + 0.5 && pt.y >= z.yMin - 0.5 && pt.y <= z.yMax + 0.5;
}

function segmentCrossesActiveZone(a: GridCoord, b: GridCoord, zones: NoFlyZone[]): boolean {
  if (!zones.length) return false;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  for (const z of zones) {
    if (!z.active) continue;
    if (pointInZone(a, z) || pointInZone(b, z) || pointInZone(mid, z)) return true;
  }
  return false;
}

function computeDroneAnimationProgress(
  droneId: DroneId,
  diff: PlanDiffSummary,
  routeAnimElapsedMs: number,
  reducedMotion: boolean,
): number {
  if (reducedMotion) return 1;
  const idx = diff.changedDroneIds.indexOf(droneId);
  if (idx === -1) return 1;
  const delay = idx * ROUTE_ANIM_STAGGER_MS;
  if (routeAnimElapsedMs >= delay + ROUTE_ANIM_DURATION_MS) return 1;
  if (routeAnimElapsedMs <= delay) return 0;
  const t = (routeAnimElapsedMs - delay) / ROUTE_ANIM_DURATION_MS;
  return 1 - Math.pow(1 - t, 3);
}

interface LiveDroneTelemetry {
  remainingPct: number;
  activeHoldRemainingSec: number;
  activeHoldTotalSec: number;
  activeScanTask: MissionTask | null;
  activeScanProgress: number;
  headingRad: number;
}

function getLiveDroneTelemetry(
  plan: DronePlan,
  drone: DroneSpec,
  tasksById: Map<string, MissionTask>,
  t: number,
): LiveDroneTelemetry {
  let distanceCells = 0;
  let scansDone = 0;
  let activeHoldRemainingSec = 0;
  let activeHoldTotalSec = 0;
  let activeScanTask: MissionTask | null = null;
  let activeScanProgress = 0;
  let headingRad = 0;
  let headingFound = false;

  for (const seg of plan.segments) {
    if (!headingFound && (seg.kind === 'transit' || seg.kind === 'return')) {
      const dx = seg.to.x - seg.from.x;
      const dy = seg.to.y - seg.from.y;
      if (Math.hypot(dx, dy) > 0.01 && t <= seg.endSec) {
        headingRad = Math.atan2(dy, dx);
        headingFound = true;
      }
    }

    if (t <= seg.startSec) break;
    const frac = seg.endSec > seg.startSec ? clamp((t - seg.startSec) / (seg.endSec - seg.startSec), 0, 1) : 1;
    if (seg.kind === 'transit' || seg.kind === 'return') {
      distanceCells += Math.hypot(seg.to.x - seg.from.x, seg.to.y - seg.from.y) * frac;
      if (t >= seg.startSec && t < seg.endSec) {
        headingRad = Math.atan2(seg.to.y - seg.from.y, seg.to.x - seg.from.x);
        headingFound = true;
      }
    } else if (seg.kind === 'scan') {
      scansDone += frac;
      if (t >= seg.startSec && t < seg.endSec && seg.taskId) {
        activeScanTask = tasksById.get(seg.taskId) ?? null;
        activeScanProgress = frac;
      }
    } else if (seg.kind === 'hold' && t >= seg.startSec && t < seg.endSec) {
      activeHoldRemainingSec = Math.max(0, seg.endSec - t);
      activeHoldTotalSec = Math.max(plan.holdSec, seg.endSec - seg.startSec);
    }
  }

  const distKm = (distanceCells * CELL_SIZE_M) / 1000;
  const whUsed = distKm * drone.burnWhPerKm + scansDone * drone.scanWh;
  const remainingPct = clamp(drone.initialChargePct - (whUsed / drone.batteryWh) * 100, 0, 100);
  return {
    remainingPct,
    activeHoldRemainingSec,
    activeHoldTotalSec,
    activeScanTask,
    activeScanProgress,
    headingRad,
  };
}

// Smooth closed quadratic midpoint spline path
function traceSmoothClosedPolygon(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[]) {
  if (pts.length < 3) return;
  const firstMidX = (pts[pts.length - 1].x + pts[0].x) / 2;
  const firstMidY = (pts[pts.length - 1].y + pts[0].y) / 2;
  ctx.beginPath();
  ctx.moveTo(firstMidX, firstMidY);
  for (let i = 0; i < pts.length; i++) {
    const curr = pts[i];
    const next = pts[(i + 1) % pts.length];
    const midX = (curr.x + next.x) / 2;
    const midY = (curr.y + next.y) / 2;
    ctx.quadraticCurveTo(curr.x, curr.y, midX, midY);
  }
  ctx.closePath();
}

function traceSmoothOpenPolyline(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[]) {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
}

// Offset an open polyline by `dist` px perpendicular to local segment tangent
function offsetPolyline(pts: { x: number; y: number }[], dist: number): { x: number; y: number }[] {
  return pts.map((pt, i) => {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: pt.x + (-dy / len) * dist, y: pt.y + (dx / len) * dist };
  });
}

function drawTopographicBase(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { transform, state, clockMs, reducedMotion } = input;
  const { width, height, scale, offsetX, offsetY } = transform;
  const boxW = GRID_COLS * scale;
  const boxH = GRID_ROWS * scale;
  const isCompact = width < 520;

  // 1. Warm Drafting Vellum background + cached procedural paper grain
  ctx.fillStyle = PALETTE.vellum;
  ctx.fillRect(0, 0, width, height);
  const grain = getPaperPattern(ctx);
  if (grain) {
    ctx.save();
    ctx.fillStyle = grain;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // 2. Subtle 100 m minor grid ticks UNDER the river so boxes never chop through water
  if (scale >= 12) {
    ctx.save();
    ctx.strokeStyle = 'rgba(220, 216, 204, 0.55)';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    for (let x = 0; x <= GRID_COLS; x++) {
      const px = Math.round(offsetX + x * scale) + 0.5;
      ctx.moveTo(px, offsetY);
      ctx.lineTo(px, offsetY + boxH);
    }
    for (let y = 0; y <= GRID_ROWS; y++) {
      const py = Math.round(offsetY + y * scale) + 0.5;
      ctx.moveTo(offsetX, py);
      ctx.lineTo(offsetX + boxW, py);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 3. Organic Flooded River (floodplain inundation wash + core smooth spline channel + drifting streamlines)
  const river = state.scenario.riverPolygon;
  const bleedCells = Math.ceil(Math.max(width, height) / Math.max(scale, 1)) + 12;
  if (river.length >= 3) {
    const riverPts = river.map((pt) => {
      let gx = pt.x;
      let gy = pt.y;
      if (gx === 0) gx = -bleedCells;
      else if (gx === GRID_COLS - 1) gx = GRID_COLS + bleedCells;
      if (gy === 0) gy = -bleedCells;
      else if (gy === GRID_ROWS - 1) gy = GRID_ROWS + bleedCells;
      return transform.gridToPx({ x: gx, y: gy });
    });

    // Layer 3a: Soft wider floodplain inundation wash + dashed flood-edge boundary
    ctx.save();
    traceSmoothClosedPolygon(ctx, riverPts);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(151, 204, 219, 0.30)';
    ctx.lineWidth = Math.max(16, scale * 2.1);
    ctx.stroke();
    ctx.fillStyle = 'rgba(151, 204, 219, 0.28)';
    ctx.fill();

    // Subtle dashed outer flood-edge hint
    ctx.strokeStyle = 'rgba(117, 177, 196, 0.42)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 5]);
    traceSmoothClosedPolygon(ctx, riverPts);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Layer 3b: Core river channel with subtle vertical depth gradient
    ctx.save();
    traceSmoothClosedPolygon(ctx, riverPts);
    const grad = ctx.createLinearGradient(0, offsetY, 0, offsetY + boxH);
    grad.addColorStop(0, '#87C2D4');
    grad.addColorStop(0.5, PALETTE.water);
    grad.addColorStop(1, '#A2D3E1');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = '#75B1C4';
    ctx.stroke();

    // Layer 3c: Translucent drifting downstream current streamlines
    ctx.clip();
    const isHorizontalRiver = state.scenario.id === 'dambreach';
    const phase = reducedMotion ? 0 : (clockMs * 0.012) % 64;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.lineWidth = 1.15;
    ctx.lineCap = 'round';
    ctx.setLineDash([28, 36]);
    ctx.lineDashOffset = -phase;
    if (isHorizontalRiver) {
      for (let y = -40; y < height + 40; y += 22) {
        ctx.beginPath();
        ctx.moveTo(-20, y);
        ctx.lineTo(width + 20, y + width * 0.14);
        ctx.stroke();
      }
    } else {
      for (let x = -height * 0.25; x < width + height * 0.25; x += 22) {
        ctx.beginPath();
        ctx.moveTo(x, -20);
        ctx.lineTo(x - height * 0.14, height + 20);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  // 4. Expanded Topographic Contours (main curve + 2 parallel echo lines + tiny elevation badges)
  const elevations = [18, 26, 34];
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  state.scenario.contourPolylines.forEach((poly, polyIdx) => {
    if (poly.length < 2) return;
    const basePts = poly.map((c) => {
      let gx = c.x;
      let gy = c.y;
      if (gx === 0) gx = -bleedCells;
      else if (gx === GRID_COLS - 1) gx = GRID_COLS + bleedCells;
      if (gy === 0) gy = -bleedCells;
      else if (gy === GRID_ROWS - 1) gy = GRID_ROWS + bleedCells;
      return transform.gridToPx({ x: gx, y: gy });
    });

    // Two subtle parallel echo elevation lines
    for (const off of [-8, 8]) {
      const echoPts = offsetPolyline(basePts, off);
      traceSmoothOpenPolyline(ctx, echoPts);
      ctx.strokeStyle = '#E6E2D6';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }

    // Primary contour line
    traceSmoothOpenPolyline(ctx, basePts);
    ctx.strokeStyle = PALETTE.contour;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Crisp aligned JetBrains Mono elevation badge on an interior segment
    const midIdx = Math.floor(poly.length / 2);
    const pA = transform.gridToPx(poly[Math.max(0, midIdx - 1)]);
    const pB = transform.gridToPx(poly[Math.min(poly.length - 1, midIdx)]);
    const bx = (pA.x + pB.x) / 2;
    const by = (pA.y + pB.y) / 2;
    if (bx > offsetX + 24 && bx < offsetX + boxW - 24 && by > offsetY + 18 && by < offsetY + boxH - 18) {
      let angle = Math.atan2(pB.y - pA.y, pB.x - pA.x);
      if (angle > Math.PI / 2) angle -= Math.PI;
      if (angle < -Math.PI / 2) angle += Math.PI;
      const elev = `${elevations[polyIdx % elevations.length]}m`;
      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(angle);
      ctx.font = `500 8.5px ${FONT_MONO}`;
      const tw = ctx.measureText(elev).width;
      ctx.fillStyle = PALETTE.vellum;
      ctx.fillRect(-tw / 2 - 3, -5.5, tw + 6, 11);
      ctx.fillStyle = 'rgba(20, 21, 23, 0.38)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(elev, 0, 0.5);
      ctx.restore();
    }
  });
  ctx.restore();

  // 5. Full-bleed crisp 1 km major graticule lines extending cleanly to viewport edges
  ctx.save();
  ctx.strokeStyle = 'rgba(205, 200, 187, 0.65)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x < GRID_COLS; x += 10) {
    const px = Math.round(offsetX + (x + 0.5) * scale) + 0.5;
    ctx.moveTo(px, 0);
    ctx.lineTo(px, height);
  }
  for (let y = 0; y < GRID_ROWS; y += 10) {
    const py = Math.round(offsetY + (y + 0.5) * scale) + 0.5;
    ctx.moveTo(0, py);
    ctx.lineTo(width, py);
  }
  ctx.stroke();

  // Active 36×24 operational airspace frame hairline
  ctx.strokeStyle = 'rgba(20, 21, 23, 0.14)';
  ctx.lineWidth = 1;
  ctx.strokeRect(offsetX, offsetY, boxW, boxH);

  // Crisp 12px aviation corner brackets
  const brk = 12;
  ctx.strokeStyle = 'rgba(20, 21, 23, 0.42)';
  ctx.lineWidth = 1.75;
  ctx.beginPath();
  // Top-left
  ctx.moveTo(offsetX, offsetY + brk);
  ctx.lineTo(offsetX, offsetY);
  ctx.lineTo(offsetX + brk, offsetY);
  // Top-right
  ctx.moveTo(offsetX + boxW - brk, offsetY);
  ctx.lineTo(offsetX + boxW, offsetY);
  ctx.lineTo(offsetX + boxW, offsetY + brk);
  // Bottom-left
  ctx.moveTo(offsetX, offsetY + boxH - brk);
  ctx.lineTo(offsetX, offsetY + boxH);
  ctx.lineTo(offsetX + brk, offsetY + boxH);
  // Bottom-right
  ctx.moveTo(offsetX + boxW - brk, offsetY + boxH);
  ctx.lineTo(offsetX + boxW, offsetY + boxH);
  ctx.lineTo(offsetX + boxW, offsetY + boxH - brk);
  ctx.stroke();

  // Sector header labels (A, B, C, D) along top edge
  ctx.font = `600 9.5px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(20, 21, 23, 0.46)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  const sectors = [
    { label: 'A', x0: 0, x1: 10 },
    { label: 'B', x0: 10, x1: 20 },
    { label: 'C', x0: 20, x1: 30 },
    { label: 'D', x0: 30, x1: GRID_COLS },
  ];
  for (const s of sectors) {
    const cx = offsetX + ((s.x0 + s.x1) / 2) * scale;
    ctx.fillText(s.label, cx, offsetY - 6);
  }

  // Distance coordinates along left & bottom margins (0.0 km, 1.0 km, 2.0 km, 3.0 km)
  ctx.font = `500 ${isCompact ? 8 : 9}px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(20, 21, 23, 0.42)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let x = 0; x < GRID_COLS; x += 10) {
    const px = offsetX + (x + 0.5) * scale;
    ctx.fillText(`${(x / 10).toFixed(1)} km`, px, offsetY + boxH + 6);
  }
  if (!isCompact) {
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let y = 0; y < GRID_ROWS; y += 10) {
      const py = offsetY + (y + 0.5) * scale;
      ctx.fillText(`${(y / 10).toFixed(1)} km`, offsetX - 7, py);
    }
  }

  // Minimal North compass arrow (N ▲) in open top-right airspace corner
  const nx = offsetX + boxW - 18;
  const ny = offsetY + 22;
  ctx.fillStyle = 'rgba(20, 21, 23, 0.62)';
  ctx.beginPath();
  ctx.moveTo(nx, ny - 10);
  ctx.lineTo(nx + 4.2, ny + 1.5);
  ctx.lineTo(nx, ny - 1.2);
  ctx.lineTo(nx - 4.2, ny + 1.5);
  ctx.closePath();
  ctx.fill();
  ctx.font = `600 8.5px ${FONT_MONO}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('N', nx, ny + 3.5);
  ctx.restore();
}

function drawSiteFootprint(
  ctx: CanvasRenderingContext2D,
  task: MissionTask,
  p: { x: number; y: number },
  scale: number,
) {
  const s = clamp(scale * 0.58, 10, 20);
  const name = task.name.toLowerCase();
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.fillStyle = 'rgba(20, 21, 23, 0.08)';
  ctx.strokeStyle = 'rgba(20, 21, 23, 0.22)';
  ctx.lineWidth = 1;

  if (name.includes('spillway') || name.includes('dam') || name.includes('culvert')) {
    // Dam weir bars
    ctx.fillRect(-s * 1.1, -s * 0.55, s * 2.2, s * 1.1);
    ctx.strokeRect(-s * 1.1, -s * 0.55, s * 2.2, s * 1.1);
    ctx.beginPath();
    ctx.moveTo(-s * 0.4, -s * 0.55);
    ctx.lineTo(-s * 0.4, s * 0.55);
    ctx.moveTo(s * 0.4, -s * 0.55);
    ctx.lineTo(s * 0.4, s * 0.55);
    ctx.stroke();
  } else if (name.includes('ferry') || name.includes('jetty') || name.includes('breakwater') || name.includes('riverbank')) {
    // Pier ticks
    ctx.beginPath();
    ctx.moveTo(-s * 1.2, 0);
    ctx.lineTo(s * 1.2, 0);
    for (let x = -s * 0.9; x <= s * 0.95; x += s * 0.45) {
      ctx.moveTo(x, -s * 0.35);
      ctx.lineTo(x, s * 0.35);
    }
    ctx.stroke();
  } else if (task.requiredSensor === 'relay' || name.includes('mast') || name.includes('beacon')) {
    // Radio mast triangle
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.05);
    ctx.lineTo(s * 0.95, s * 0.72);
    ctx.lineTo(-s * 0.95, s * 0.72);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else {
    // Crisp architectural building footprint
    ctx.beginPath();
    ctx.rect(-s * 0.95, -s * 0.65, s * 1.9, s * 1.3);
    ctx.fill();
    ctx.stroke();
    ctx.strokeRect(-s * 0.55, -s * 0.3, s * 0.45, s * 0.6);
  }
  ctx.restore();
}

function drawNoFlyZoneRect(
  ctx: CanvasRenderingContext2D,
  transform: ChartTransform,
  rect: ZonePreview,
  opts: { label: string; sublabel?: string; isSelected?: boolean; isHovered?: boolean; isPreview?: boolean },
) {
  const tl = transform.gridToPx({ x: rect.xMin - 0.5, y: rect.yMin - 0.5 });
  const br = transform.gridToPx({ x: rect.xMax + 0.5, y: rect.yMax + 0.5 });
  const x = tl.x;
  const y = tl.y;
  const w = Math.max(1, br.x - tl.x);
  const h = Math.max(1, br.y - tl.y);

  ctx.save();
  ctx.fillStyle = opts.isPreview ? 'rgba(217, 45, 32, 0.11)' : 'rgba(217, 45, 32, 0.14)';
  ctx.fillRect(x, y, w, h);

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.strokeStyle = opts.isPreview ? 'rgba(217, 45, 32, 0.22)' : 'rgba(217, 45, 32, 0.28)';
  ctx.lineWidth = 1;
  const step = 8;
  ctx.beginPath();
  for (let d = -h; d < w + h; d += step) {
    ctx.moveTo(x + d, y);
    ctx.lineTo(x + d - h, y + h);
  }
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = PALETTE.closure;
  ctx.lineWidth = opts.isSelected ? 2.5 : opts.isHovered ? 2 : 1.5;
  ctx.setLineDash([5, 4]);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);

  if (opts.isSelected) {
    ctx.strokeStyle = 'rgba(20, 21, 23, 0.35)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x - 3, y - 3, w + 6, h + 6);
  }

  const cx = x + w / 2;
  const cy = y + h / 2;
  if (opts.isPreview) {
    drawPill(ctx, cx, cy, opts.label, {
      bg: PALETTE.closure,
      fg: '#FFFFFF',
      font: `600 10px ${FONT_MONO}`,
      padX: 7,
      padY: 3,
      shadow: true,
    });
  } else {
    const title = opts.label.toUpperCase();
    const showTwoLines = h >= 44 && opts.sublabel;
    if (showTwoLines) {
      drawPill(ctx, cx, cy - 8, title, {
        bg: PALETTE.closure,
        fg: '#FFFFFF',
        font: `600 9.5px ${FONT_MONO}`,
        padX: 6,
        padY: 2.5,
      });
      drawPill(ctx, cx, cy + 9, opts.sublabel!, {
        bg: 'rgba(246, 245, 240, 0.94)',
        fg: PALETTE.closure,
        border: 'rgba(217, 45, 32, 0.35)',
        font: `600 8.5px ${FONT_MONO}`,
        padX: 5,
        padY: 2,
      });
    } else {
      const compact = opts.sublabel && w > 120 ? `${title} · ${opts.sublabel}` : title;
      drawPill(ctx, cx, cy, compact, {
        bg: PALETTE.closure,
        fg: '#FFFFFF',
        font: `600 9.5px ${FONT_MONO}`,
        padX: 6,
        padY: 2.5,
      });
    }
  }
  ctx.restore();
}

// Collapse collinear intermediate waypoints so rounded corner fillets look buttery smooth
function simplifyCollinear(pts: { x: number; y: number }[]): { x: number; y: number }[] {
  if (pts.length <= 2) return pts;
  const out: { x: number; y: number }[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) > 0.5) out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// Build a rounded-corner polyline (subdividing each fillet arc into clean micro-segments for progress clipping)
function buildRoundedPath(rawPts: { x: number; y: number }[], radius: number): { x: number; y: number }[] {
  const pts = simplifyCollinear(rawPts);
  if (pts.length <= 2 || radius <= 0.5) return pts;

  const out: { x: number; y: number }[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];

    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l2 = Math.hypot(v2x, v2y);

    const r = Math.min(radius, l1 * 0.45, l2 * 0.45);
    if (r < 1) {
      out.push(curr);
      continue;
    }

    const start = { x: curr.x + (v1x / l1) * r, y: curr.y + (v1y / l1) * r };
    const end = { x: curr.x + (v2x / l2) * r, y: curr.y + (v2y / l2) * r };
    out.push(start);
    const steps = 6;
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const omt = 1 - t;
      out.push({
        x: omt * omt * start.x + 2 * omt * t * curr.x + t * t * end.x,
        y: omt * omt * start.y + 2 * omt * t * curr.y + t * t * end.y,
      });
    }
    out.push(end);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function splitPlanPolylines(plan: DronePlan, transform: ChartTransform) {
  const transit: { x: number; y: number }[] = [];
  const returnLeg: { x: number; y: number }[] = [];

  for (const seg of plan.segments) {
    if (seg.kind === 'transit') {
      const pf = transform.gridToPx(seg.from);
      const pt = transform.gridToPx(seg.to);
      if (!transit.length || Math.hypot(transit[transit.length - 1].x - pf.x, transit[transit.length - 1].y - pf.y) > 0.5) {
        transit.push(pf);
      }
      transit.push(pt);
    } else if (seg.kind === 'return') {
      const pf = transform.gridToPx(seg.from);
      const pt = transform.gridToPx(seg.to);
      if (!returnLeg.length || Math.hypot(returnLeg[returnLeg.length - 1].x - pf.x, returnLeg[returnLeg.length - 1].y - pf.y) > 0.5) {
        returnLeg.push(pf);
      }
      returnLeg.push(pt);
    }
  }

  return { transit, returnLeg };
}

function tracePartialPolyline(
  ctx: CanvasRenderingContext2D,
  pts: { x: number; y: number }[],
  startDist: number,
  endDist: number,
): { tip: { x: number; y: number }; totalLen: number; cumLen: number[] } {
  const cumLen: number[] = [0];
  let totalLen = 0;
  for (let i = 1; i < pts.length; i++) {
    totalLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    cumLen.push(totalLen);
  }
  const s = clamp(startDist, 0, totalLen);
  const e = clamp(endDist, s, totalLen);
  let tip = pts[0];
  let started = false;

  ctx.beginPath();
  for (let i = 1; i < pts.length; i++) {
    const d0 = cumLen[i - 1];
    const d1 = cumLen[i];
    if (d1 < s) continue;
    const segLen = d1 - d0 || 1;
    if (!started) {
      const f = clamp((s - d0) / segLen, 0, 1);
      const sx = pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f;
      const sy = pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f;
      ctx.moveTo(sx, sy);
      tip = { x: sx, y: sy };
      started = true;
    }
    if (d1 <= e) {
      ctx.lineTo(pts[i].x, pts[i].y);
      tip = pts[i];
    } else {
      const f = clamp((e - d0) / segLen, 0, 1);
      const ex = pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f;
      const ey = pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f;
      ctx.lineTo(ex, ey);
      tip = { x: ex, y: ey };
      break;
    }
  }
  return { tip, totalLen, cumLen };
}

function drawChevronsAlongPath(
  ctx: CanvasRenderingContext2D,
  pts: { x: number; y: number }[],
  cumLen: number[],
  maxDist: number,
  color: string,
  spacing: number,
  offsetPx: number,
  size: number,
  alpha: number,
) {
  if (maxDist < 24) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.globalAlpha = alpha;
  ctx.lineWidth = 1.7;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const startOffset = ((offsetPx % spacing) + spacing) % spacing;
  for (let d = Math.max(20, startOffset); d <= maxDist - 14; d += spacing) {
    let segIdx = 1;
    while (segIdx < cumLen.length - 1 && cumLen[segIdx] < d) segIdx++;
    const d0 = cumLen[segIdx - 1];
    const d1 = cumLen[segIdx];
    const len = d1 - d0;
    if (len < 0.5) continue;
    const f = (d - d0) / len;
    const cx = pts[segIdx - 1].x + (pts[segIdx].x - pts[segIdx - 1].x) * f;
    const cy = pts[segIdx - 1].y + (pts[segIdx].y - pts[segIdx - 1].y) * f;
    const ux = (pts[segIdx].x - pts[segIdx - 1].x) / len;
    const uy = (pts[segIdx].y - pts[segIdx - 1].y) / len;
    const px = -uy;
    const py = ux;

    ctx.beginPath();
    ctx.moveTo(cx - ux * size + px * size * 0.85, cy - uy * size + py * size * 0.85);
    ctx.lineTo(cx + ux * size * 0.65, cy + uy * size * 0.65);
    ctx.lineTo(cx - ux * size - px * size * 0.85, cy - uy * size - py * size * 0.85);
    ctx.stroke();
  }
  ctx.restore();
}

function drawRoutes(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { state, activePlan, priorPlan, diff, transform, routeAnimElapsedMs, reducedMotion, clockMs } = input;
  const selectedDroneId = state.selectedEntity?.kind === 'drone' ? state.selectedEntity.id : null;
  const activeZones = state.noFlyZones.filter((z) => z.active);
  const filletRadius = Math.min(14, transform.scale * 0.42);
  const flowOffset = reducedMotion ? 24 : (clockMs * 0.022) % 88;

  // 1. Prior ghost routes (when Before/After is active)
  if (state.showBeforeAfter && priorPlan) {
    ctx.save();
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const droneId of diff.changedDroneIds) {
      const drone = state.drones.find((d) => d.id === droneId);
      const priorDronePlan = priorPlan.dronePlans[droneId];
      if (!drone || !priorDronePlan || priorDronePlan.waypoints.length < 2) continue;
      const smoothPrior = buildRoundedPath(
        priorDronePlan.waypoints.map((wp) => transform.gridToPx(wp)),
        filletRadius,
      );
      ctx.strokeStyle = drone.color;
      ctx.globalAlpha = 0.32;
      ctx.beginPath();
      smoothPrior.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    }
    ctx.restore();
  }

  // 2. Active rounded aerospace corridors (return leg first beneath outbound transit legs)
  for (const drone of state.drones) {
    const plan = activePlan.dronePlans[drone.id];
    if (!plan || plan.waypoints.length < 2) continue;
    const progress = computeDroneAnimationProgress(drone.id, diff, routeAnimElapsedMs, reducedMotion);
    const { transit, returnLeg } = splitPlanPolylines(plan, transform);
    const isSelected = selectedDroneId === drone.id;

    // Return-to-depot leg: lighter 1.5px dashed [4, 5] at 48% opacity
    if (returnLeg.length >= 2 && progress > 0.25) {
      const retSmooth = buildRoundedPath(returnLeg, filletRadius);
      const retProgress = clamp((progress - 0.25) / 0.75, 0, 1);
      ctx.save();
      const { totalLen, cumLen } = tracePartialPolyline(ctx, retSmooth, 0, Infinity);
      tracePartialPolyline(ctx, retSmooth, 0, totalLen * retProgress);
      ctx.strokeStyle = drone.color;
      ctx.globalAlpha = isSelected ? 0.72 : 0.48;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 5]);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      // Tiny home-return chevron near midpoint
      if (retProgress > 0.6) {
        drawChevronsAlongPath(ctx, retSmooth, cumLen, totalLen * retProgress, drone.color, 130, totalLen * 0.5, 3.3, 0.55);
      }
    }

    // Outbound mission legs: crisp 2.6px solid + faint 7px halo + animated chevron pips
    if (transit.length >= 2 && progress > 0) {
      const outSmooth = buildRoundedPath(transit, filletRadius);
      ctx.save();
      const { totalLen, cumLen } = tracePartialPolyline(ctx, outSmooth, 0, Infinity);
      const drawEnd = totalLen * progress;

      // Faint soft corridor halo (10% opacity)
      tracePartialPolyline(ctx, outSmooth, 0, drawEnd);
      ctx.strokeStyle = drone.color;
      ctx.globalAlpha = isSelected ? 0.22 : 0.1;
      ctx.lineWidth = isSelected ? 9 : 7;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();

      // Crisp vellum separation stroke so crossings read cleanly
      tracePartialPolyline(ctx, outSmooth, 0, drawEnd);
      ctx.globalAlpha = 0.65;
      ctx.strokeStyle = PALETTE.vellum;
      ctx.lineWidth = 4.2;
      ctx.stroke();

      // Solid primary mission vector
      const { tip } = tracePartialPolyline(ctx, outSmooth, 0, drawEnd);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = drone.color;
      ctx.lineWidth = isSelected ? 3.2 : 2.6;
      ctx.stroke();

      // Animated sweep highlight while redrawing newly assigned legs
      if (progress > 0.02 && progress < 0.995) {
        tracePartialPolyline(ctx, outSmooth, Math.max(0, drawEnd - 44), drawEnd);
        ctx.strokeStyle = '#FFFFFF';
        ctx.globalAlpha = 0.72;
        ctx.lineWidth = 2.4;
        ctx.stroke();

        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 2.25;
        ctx.strokeStyle = drone.color;
        ctx.stroke();
      }
      ctx.restore();

      // Flowing directional chevron pips along outbound corridor
      drawChevronsAlongPath(ctx, outSmooth, cumLen, drawEnd, drone.color, 88, flowOffset, 3.8, 0.78);
    }

    // 3. Live Perturbation Tension: highlight segments crossing active closures while dirty
    if (state.isDirty && activeZones.length > 0 && progress > 0) {
      ctx.save();
      ctx.strokeStyle = PALETTE.closure;
      ctx.lineWidth = 2.8;
      ctx.setLineDash([5, 4]);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 1; i < plan.waypoints.length; i++) {
        const a = plan.waypoints[i - 1];
        const b = plan.waypoints[i];
        if (segmentCrossesActiveZone(a, b, activeZones)) {
          const pa = transform.gridToPx(a);
          const pb = transform.gridToPx(b);
          ctx.moveTo(pa.x, pa.y);
          ctx.lineTo(pb.x, pb.y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }
  }
}

function drawDepotMarkers(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { state, transform } = input;
  for (const drone of state.drones) {
    const p = transform.gridToPx(drone.depot);
    const s = 6;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - s);
    ctx.lineTo(p.x + s, p.y);
    ctx.lineTo(p.x, p.y + s);
    ctx.lineTo(p.x - s, p.y);
    ctx.closePath();
    ctx.fillStyle = PALETTE.vellum;
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = drone.color;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.x, p.y, 1.7, 0, Math.PI * 2);
    ctx.fillStyle = drone.color;
    ctx.fill();
    ctx.restore();
  }
}

function drawSensorGlyph(
  ctx: CanvasRenderingContext2D,
  sensor: SensorType,
  cx: number,
  cy: number,
  size: number,
  color: string,
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.35;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (sensor === 'thermal') {
    const r = size * 0.62;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.quadraticCurveTo(cx + r * 0.85, cy + r * 0.05, cx, cy + r * 0.9);
    ctx.quadraticCurveTo(cx - r * 0.85, cy + r * 0.05, cx, cy - r);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = color === '#FFFFFF' ? PALETTE.action : '#FFFFFF';
    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.28, r * 0.28, 0, Math.PI * 2);
    ctx.fill();
  } else if (sensor === 'optical') {
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.56, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.22, 0, Math.PI * 2);
    ctx.fill();
  } else if (sensor === 'lidar') {
    const hw = size * 0.58;
    const gap = size * 0.36;
    ctx.beginPath();
    ctx.moveTo(cx - hw, cy - gap);
    ctx.lineTo(cx + hw, cy - gap);
    ctx.moveTo(cx - hw * 0.72, cy);
    ctx.lineTo(cx + hw * 0.72, cy);
    ctx.moveTo(cx - hw, cy + gap);
    ctx.lineTo(cx + hw, cy + gap);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(cx, cy + size * 0.22, size * 0.16, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy + size * 0.22, size * 0.44, -Math.PI * 0.82, -Math.PI * 0.18);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy + size * 0.22, size * 0.72, -Math.PI * 0.82, -Math.PI * 0.18);
    ctx.stroke();
  }
  ctx.restore();
}

function drawTaskPin(
  ctx: CanvasRenderingContext2D,
  task: MissionTask,
  p: { x: number; y: number },
  opts: {
    isSelected: boolean;
    isHovered: boolean;
    isCompleted: boolean;
    isUnassigned: boolean;
    arrivalSec: number | null;
    currentTimeSec: number;
    diffRow?: TaskHandoffRow;
    showBeforeAfter: boolean;
    hasPriorPlan: boolean;
    canvasWidth: number;
    canvasHeight: number;
    scale: number;
    reducedMotion: boolean;
  },
) {
  const isCompact = opts.canvasWidth < 520;
  const r = opts.isSelected
    ? isCompact ? 8.5 : 11
    : task.priority === 'P1'
      ? isCompact ? 7.5 : 10
      : isCompact ? 6.5 : 9;

  // Whisper-subtle architectural ground footprint beneath pin
  drawSiteFootprint(ctx, task, p, opts.scale);

  // Completion ripple right after SCAN_DWELL_SEC completes
  if (opts.isCompleted && opts.arrivalSec !== null && !opts.reducedMotion) {
    const doneAt = opts.arrivalSec + SCAN_DWELL_SEC;
    const elapsed = opts.currentTimeSec - doneAt;
    if (elapsed >= 0 && elapsed <= 22) {
      const f = elapsed / 22;
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + f * 22, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(0, 119, 107, ${(1 - f) * 0.65})`;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }
  }

  // Selection halo
  if (opts.isSelected || opts.isHovered) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2);
    ctx.strokeStyle = opts.isSelected ? PALETTE.ink : 'rgba(20, 21, 23, 0.35)';
    ctx.lineWidth = opts.isSelected ? 2 : 1.5;
    ctx.stroke();
    ctx.restore();
  }

  // Main pin disc with soft contact shadow
  ctx.save();
  ctx.shadowColor = 'rgba(20, 21, 23, 0.16)';
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 2;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  if (task.priority === 'P1') {
    ctx.fillStyle = PALETTE.action;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = opts.isSelected ? 2 : 1.5;
    ctx.strokeStyle = opts.isSelected ? PALETTE.ink : '#FFFFFF';
    ctx.stroke();
  } else if (task.priority === 'P2') {
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 2;
    ctx.strokeStyle = PALETTE.ink;
    ctx.stroke();
  } else {
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#6B6860';
    ctx.stroke();
  }
  ctx.restore();

  const glyphColor =
    task.priority === 'P1' ? '#FFFFFF' : task.priority === 'P2' ? PALETTE.ink : '#5C5951';
  drawSensorGlyph(ctx, task.requiredSensor, p.x, p.y, isCompact ? 5.8 : 7.2, glyphColor);

  // Completed check stamp
  if (opts.isCompleted) {
    const bx = p.x + r * 0.72;
    const by = p.y - r * 0.72;
    ctx.save();
    ctx.beginPath();
    ctx.arc(bx, by, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = PALETTE.drones.K02;
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(bx - 2.6, by + 0.2);
    ctx.lineTo(bx - 0.6, by + 2.1);
    ctx.lineTo(bx + 2.7, by - 1.8);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  // Unassigned warning dot
  if (opts.isUnassigned) {
    const wx = p.x - r * 0.78;
    const wy = p.y - r * 0.78;
    ctx.save();
    ctx.beginPath();
    ctx.arc(wx, wy, 4.8, 0, Math.PI * 2);
    ctx.fillStyle = PALETTE.closure;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
    ctx.restore();
  }

  // Crisp pill-halo site label (never collides with routes or river edges)
  const nearBottom = p.y > opts.canvasHeight - 135;
  const placeAbove = nearBottom || (isCompact && task.priority === 'P2' && p.x < opts.canvasWidth * 0.4);
  const labelY = placeAbove ? p.y - r - (isCompact ? 11 : 13) : p.y + r + (isCompact ? 12 : 14);
  const labelText = task.priority === 'P1' ? `P1 ${task.name}` : task.name;
  let align: 'left' | 'center' | 'right' = 'center';
  let labelX = p.x;
  if (p.x < 78) {
    align = 'left';
    labelX = p.x - r;
  } else if (p.x > opts.canvasWidth - 78) {
    align = 'right';
    labelX = p.x + r;
  }

  drawLabelPill(ctx, labelText, labelX, labelY, { align, isCompact });

  // Compact arrival time micro-badge beside pin (desktop or when Before/After isn't crowding it)
  if (!isCompact && opts.arrivalSec !== null && !(opts.showBeforeAfter && opts.hasPriorPlan && opts.diffRow && (opts.diffRow.status === 'added' || opts.diffRow.status === 'handoff' || opts.diffRow.status === 'shifted'))) {
    const nearRight = p.x > opts.canvasWidth - 96;
    const arrX = nearRight ? p.x - r - 6 : p.x + r + 6;
    drawPill(ctx, arrX, p.y, formatClockMMSS(opts.arrivalSec), {
      bg: 'rgba(246, 245, 240, 0.90)',
      fg: 'rgba(20, 21, 23, 0.72)',
      border: 'rgba(20, 21, 23, 0.12)',
      font: `500 8.5px ${FONT_MONO}`,
      padX: 4,
      padY: 1,
      align: nearRight ? 'right' : 'left',
    });
  }

  // Elevated Before/After callout pills with crisp leader ticks
  if (opts.showBeforeAfter && opts.hasPriorPlan && opts.diffRow) {
    const pillY = nearBottom ? p.y - r - 32 : p.y - r - 16;
    const onLeft = p.x > opts.canvasWidth - 140;
    const pillX = onLeft ? p.x - 20 : p.x + 20;
    const pillAlign: 'left' | 'right' = onLeft ? 'right' : 'left';

    const drawLeader = () => {
      ctx.save();
      ctx.strokeStyle = 'rgba(20, 21, 23, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p.x + (onLeft ? -r * 0.7 : r * 0.7), p.y - r * 0.6);
      ctx.lineTo(pillX, pillY);
      ctx.stroke();
      ctx.restore();
    };

    if (opts.diffRow.status === 'added' && opts.diffRow.afterArrivalSec !== null) {
      drawLeader();
      drawPill(ctx, pillX, pillY, formatCompactDuration(opts.diffRow.afterArrivalSec), {
        bg: PALETTE.action,
        fg: '#FFFFFF',
        font: `600 9.5px ${FONT_MONO}`,
        padX: 6,
        padY: 2.5,
        align: pillAlign,
        shadow: true,
      });
    } else if (
      (opts.diffRow.status === 'handoff' || opts.diffRow.status === 'shifted') &&
      opts.diffRow.deltaSec !== null &&
      Math.abs(Math.round(opts.diffRow.deltaSec)) > 0
    ) {
      const deltaLabel = formatSignedDelta(opts.diffRow.deltaSec);
      const fullLabel =
        !isCompact && opts.diffRow.status === 'handoff' && opts.diffRow.beforeDroneId && opts.diffRow.afterDroneId
          ? `${opts.diffRow.beforeDroneId} → ${opts.diffRow.afterDroneId} · ${deltaLabel}`
          : deltaLabel;
      if (deltaLabel) {
        drawLeader();
        drawPill(ctx, pillX, pillY, fullLabel, {
          bg: PALETTE.ink,
          fg: '#FFFFFF',
          font: `600 9px ${FONT_MONO}`,
          padX: 6,
          padY: 2.5,
          align: pillAlign,
          shadow: true,
        });
      }
    }
  }
}

function drawTasks(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { state, activePlan, priorPlan, diff, completedTaskIds, transform, hoverTaskId, reducedMotion } = input;
  const unassignedSet = new Set(activePlan.unassigned.map((u) => u.taskId));
  const diffByTask = new Map(diff.rows.map((r) => [r.taskId, r]));
  const selectedTaskId = state.selectedEntity?.kind === 'task' ? state.selectedEntity.id : null;

  for (const task of state.tasks) {
    const p = transform.gridToPx(task.coord);
    const arrival = activePlan.taskArrivalMap[task.id]?.arrivalSec ?? null;
    drawTaskPin(ctx, task, p, {
      isSelected: selectedTaskId === task.id,
      isHovered: hoverTaskId === task.id,
      isCompleted: completedTaskIds.has(task.id),
      isUnassigned: unassignedSet.has(task.id),
      arrivalSec: arrival,
      currentTimeSec: state.playback.currentTimeSec,
      diffRow: diffByTask.get(task.id),
      showBeforeAfter: state.showBeforeAfter,
      hasPriorPlan: priorPlan !== null,
      canvasWidth: transform.width,
      canvasHeight: transform.height,
      scale: transform.scale,
      reducedMotion,
    });
  }
}

function drawConflictCaliper(
  ctx: CanvasRenderingContext2D,
  conflict: ConflictRecord,
  input: ChartRenderInput,
) {
  const { state, activePlan, transform } = input;
  const droneA = state.drones.find((d) => d.id === conflict.droneA);
  const droneB = state.drones.find((d) => d.id === conflict.droneB);
  if (!droneA || !droneB) return;

  const t = state.playback.currentTimeSec;
  const posA = getDronePositionAtTime(activePlan.dronePlans[droneA.id], droneA.depot, t);
  const posB = getDronePositionAtTime(activePlan.dronePlans[droneB.id], droneB.depot, t);
  const distM = Math.hypot(posA.x - posB.x, posA.y - posB.y) * CELL_SIZE_M;
  const isClear = distM >= MIN_SEPARATION_M - 0.05;

  const pa = transform.gridToPx(posA);
  const pb = transform.gridToPx(posB);
  const dx = pb.x - pa.x;
  const dy = pb.y - pa.y;
  const len = Math.hypot(dx, dy);

  const caliperColor = isClear ? PALETTE.drones.K02 : PALETTE.closure;

  ctx.save();
  ctx.strokeStyle = caliperColor;
  ctx.lineWidth = 1.75;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(pa.x, pa.y);
  ctx.lineTo(pb.x, pb.y);
  ctx.stroke();
  ctx.setLineDash([]);

  if (len > 1) {
    const nx = (-dy / len) * 6;
    const ny = (dx / len) * 6;
    ctx.beginPath();
    ctx.moveTo(pa.x - nx, pa.y - ny);
    ctx.lineTo(pa.x + nx, pa.y + ny);
    ctx.moveTo(pb.x - nx, pb.y - ny);
    ctx.lineTo(pb.x + nx, pb.y + ny);
    ctx.stroke();
  }

  const mx = (pa.x + pb.x) / 2;
  const my = (pa.y + pb.y) / 2;
  const offDist = len < 60 ? 78 : 60;
  const labelX = len > 1 ? mx + (-dy / len) * offDist : mx - offDist;
  const labelY = len > 1 ? my + (dx / len) * offDist - 10 : my - offDist;
  drawPill(ctx, labelX, labelY, `${distM.toFixed(1)} m ${isClear ? 'CLEAR' : 'BREACH'}`, {
    bg: isClear ? PALETTE.ink : PALETTE.closure,
    fg: '#FFFFFF',
    font: `600 9.5px ${FONT_MONO}`,
    padX: 6,
    padY: 2.5,
    shadow: true,
  });
  ctx.restore();
}

function drawConflicts(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { state, activePlan, transform, hoverConflictId, clockMs, reducedMotion } = input;
  const selectedConflictId = state.selectedEntity?.kind === 'conflict' ? state.selectedEntity.id : null;

  for (const conflict of activePlan.conflicts) {
    const p = transform.gridToPx(conflict.coord);
    const isSelected = selectedConflictId === conflict.id;
    const isHovered = hoverConflictId === conflict.id;
    const nearInTime = Math.abs(state.playback.currentTimeSec - conflict.timeSec) <= 20;

    if (isSelected || nearInTime) {
      drawConflictCaliper(ctx, conflict, input);
    }

    if (!conflict.resolved && !reducedMotion) {
      const pulse = (clockMs % 1600) / 1600;
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, 10 + pulse * 14, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(217, 45, 32, ${(1 - pulse) * 0.55})`;
      ctx.lineWidth = 1.75;
      ctx.stroke();
      ctx.restore();
    }

    const s = isSelected ? 10 : 8.5;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - s);
    ctx.lineTo(p.x + s, p.y);
    ctx.lineTo(p.x, p.y + s);
    ctx.lineTo(p.x - s, p.y);
    ctx.closePath();

    ctx.fillStyle = conflict.resolved ? '#FEF3C7' : PALETTE.closure;
    ctx.fill();
    ctx.lineWidth = isSelected || isHovered ? 2.25 : 1.75;
    ctx.strokeStyle = conflict.resolved ? PALETTE.ink : '#FFFFFF';
    ctx.stroke();

    ctx.fillStyle = conflict.resolved ? PALETTE.ink : '#FFFFFF';
    ctx.font = `700 9.5px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(conflict.resolved ? '↔' : '!', p.x, p.y + 0.5);
    ctx.restore();

    drawPill(ctx, p.x, p.y + s + 10, `${Math.round(conflict.timeSec)} s`, {
      bg: conflict.resolved ? 'rgba(246, 245, 240, 0.94)' : PALETTE.closure,
      fg: conflict.resolved ? PALETTE.ink : '#FFFFFF',
      border: conflict.resolved ? 'rgba(20, 21, 23, 0.25)' : undefined,
      font: `600 9px ${FONT_MONO}`,
      padX: 5,
      padY: 1.5,
    });
  }
}

function sensorCodes(sensors: SensorType[]): string {
  const map: Record<SensorType, string> = { thermal: 'T', optical: 'O', lidar: 'L', relay: 'R' };
  return sensors.map((s) => map[s]).join('·');
}

function drawOrientedQuadcopter(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  headingRad: number,
  color: string,
  scaleFactor: number,
) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(headingRad);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.55;
  ctx.lineCap = 'round';
  const arm = 4.9 * scaleFactor;
  ctx.beginPath();
  ctx.moveTo(-arm, -arm);
  ctx.lineTo(arm, arm);
  ctx.moveTo(arm, -arm);
  ctx.lineTo(-arm, arm);
  ctx.stroke();

  const rotors = [
    [-arm, -arm],
    [arm, -arm],
    [-arm, arm],
    [arm, arm],
  ];
  for (const [rx, ry] of rotors) {
    ctx.beginPath();
    ctx.arc(rx, ry, 2.2 * scaleFactor, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  // Aerospace body & bright directional nose tick
  ctx.beginPath();
  ctx.arc(0, 0, 2.1 * scaleFactor, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(2.4 * scaleFactor, 0);
  ctx.lineTo(7.4 * scaleFactor, 0);
  ctx.strokeStyle = PALETTE.action;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function drawActiveScanSweep(
  ctx: CanvasRenderingContext2D,
  p: { x: number; y: number },
  sensor: SensorType,
  droneColor: string,
  clockMs: number,
  reducedMotion: boolean,
) {
  const angle = reducedMotion ? 0.4 : (clockMs * 0.004) % (Math.PI * 2);
  const pulse = reducedMotion ? 0.45 : (clockMs % 1400) / 1400;
  ctx.save();

  if (sensor === 'thermal') {
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.arc(p.x, p.y, 34, angle, angle + 0.95);
    ctx.closePath();
    ctx.fillStyle = 'rgba(249, 102, 44, 0.24)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(p.x, p.y, 34, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(249, 102, 44, 0.45)';
    ctx.lineWidth = 1;
    ctx.stroke();
  } else if (sensor === 'lidar') {
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.arc(p.x, p.y, 36, angle, angle + 0.48);
    ctx.closePath();
    ctx.fillStyle = 'rgba(164, 95, 0, 0.20)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(p.x, p.y, 36, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(164, 95, 0, 0.35)';
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.setLineDash([]);
  } else if (sensor === 'relay') {
    for (let i = 0; i < 2; i++) {
      const f = (pulse + i * 0.5) % 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 14 + f * 30, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(109, 60, 232, ${(1 - f) * 0.55})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  } else {
    // Optical crisp aperture pulse
    ctx.beginPath();
    ctx.arc(p.x, p.y, 18 + pulse * 16, 0, Math.PI * 2);
    ctx.strokeStyle = droneColor;
    ctx.globalAlpha = (1 - pulse) * 0.55;
    ctx.lineWidth = 1.75;
    ctx.stroke();
  }
  ctx.restore();
}

function drawSegmentedBatteryArc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  arcR: number,
  remainingPct: number,
  battColor: string,
) {
  const segCount = 4;
  const gapRad = 0.14;
  const segSpan = (Math.PI * 2) / segCount - gapRad;
  const startBase = -Math.PI / 2 + gapRad / 2;
  const totalFill = (remainingPct / 100) * segCount;

  ctx.save();
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  for (let i = 0; i < segCount; i++) {
    const a0 = startBase + i * (segSpan + gapRad);
    const a1 = a0 + segSpan;
    ctx.beginPath();
    ctx.arc(cx, cy, arcR, a0, a1);
    ctx.strokeStyle = 'rgba(20, 21, 23, 0.12)';
    ctx.stroke();

    const segFill = clamp(totalFill - i, 0, 1);
    if (segFill > 0.02) {
      ctx.beginPath();
      ctx.arc(cx, cy, arcR, a0, a0 + segSpan * segFill);
      ctx.strokeStyle = battColor;
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawDrones(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { state, activePlan, transform, hoverDroneId, clockMs, reducedMotion } = input;
  const selectedDroneId = state.selectedEntity?.kind === 'drone' ? state.selectedEntity.id : null;
  const t = state.playback.currentTimeSec;
  const batteryToolActive = state.activeTool === 'battery';
  const isCompact = transform.width < 520;
  const tasksById = new Map(state.tasks.map((task) => [task.id, task]));

  for (const drone of state.drones) {
    const plan = activePlan.dronePlans[drone.id];
    const pos = getDronePositionAtTime(plan, drone.depot, t);
    const p = transform.gridToPx(pos);
    const telemetry = getLiveDroneTelemetry(plan, drone, tasksById, t);
    const { remainingPct, activeHoldRemainingSec, activeHoldTotalSec, activeScanTask, headingRad } = telemetry;
    const isSelected = selectedDroneId === drone.id;
    const isHovered = hoverDroneId === drone.id;
    const r = isCompact ? 10 : 13.5;

    // Active rotating sensor scan sweep around site
    if (activeScanTask) {
      drawActiveScanSweep(ctx, p, activeScanTask.requiredSensor, drone.color, clockMs, reducedMotion);
    }

    // Active holding-pattern dashed orbit ring
    if (activeHoldRemainingSec > 0.05) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 9, 0, Math.PI * 2);
      ctx.strokeStyle = PALETTE.action;
      ctx.globalAlpha = 0.75;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 4]);
      ctx.lineDashOffset = reducedMotion ? 0 : -(clockMs * 0.02);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Tool / selection ring
    if (batteryToolActive && isHovered) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 7, 0, Math.PI * 2);
      ctx.strokeStyle = drone.color;
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    } else if (isSelected || isHovered) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 7, 0, Math.PI * 2);
      ctx.strokeStyle = isSelected ? PALETTE.ink : 'rgba(20, 21, 23, 0.35)';
      ctx.lineWidth = isSelected ? 2 : 1.5;
      ctx.stroke();
      ctx.restore();
    }

    // Soft ground shadow offset (0, 4px)
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + 4.5, r * 0.96, r * 0.88, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(20, 21, 23, 0.16)';
    ctx.fill();
    ctx.restore();

    // Aviation token body
    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = drone.color;
    ctx.stroke();
    ctx.restore();

    // Segmented radial battery arc around outer rim
    const battColor = remainingPct <= 20 ? PALETTE.closure : remainingPct <= 35 ? '#D97706' : drone.color;
    drawSegmentedBatteryArc(ctx, p.x, p.y, r + 3.8, remainingPct, battColor);

    // Oriented 4-rotor aerospace icon with directional nose tick
    drawOrientedQuadcopter(ctx, p.x, p.y, headingRad, drone.color, isCompact ? 0.78 : 1);

    // Smart label placement: offset OPPOSITE first outgoing leg direction (clamped cleanly away from lines & edges)
    const firstLeg = plan.segments.find((s) => s.kind === 'transit');
    const outDx = firstLeg ? firstLeg.to.x - firstLeg.from.x : 1;
    const placeBelowCompact = isCompact && outDx > 0.1 && p.x < 72 && p.y < transform.height - 170;
    const placeLeft = outDx > 0.1 ? true : outDx < -0.1 ? false : p.x > transform.width - 110;
    let align: 'left' | 'right' | 'center' = placeBelowCompact ? 'center' : placeLeft ? 'right' : 'left';
    let badgeX = placeBelowCompact ? p.x : placeLeft ? p.x - r - (isCompact ? 5 : 8) : p.x + r + (isCompact ? 5 : 8);
    let badgeY = placeBelowCompact ? p.y + r + 11 : isCompact ? p.y : p.y - 4;

    if (!placeBelowCompact) {
      if (align === 'right' && badgeX < 46) {
        align = 'left';
        badgeX = p.x + r + (isCompact ? 5 : 8);
      } else if (align === 'left' && badgeX > transform.width - 46) {
        align = 'right';
        badgeX = p.x - r - (isCompact ? 5 : 8);
      }
    }

    const rect = drawPill(ctx, badgeX, badgeY, drone.id, {
      bg: PALETTE.ink,
      fg: '#FFFFFF',
      font: `600 ${isCompact ? 8 : 9.5}px ${FONT_MONO}`,
      padX: isCompact ? 3.5 : 5,
      padY: isCompact ? 1 : 1.5,
      align,
      shadow: true,
    });
    if (!isCompact) {
      drawPill(ctx, badgeX, p.y + 10, `${sensorCodes(drone.sensors)}`, {
        bg: 'rgba(246, 245, 240, 0.94)',
        fg: drone.color,
        border: 'rgba(20, 21, 23, 0.16)',
        font: `600 8px ${FONT_MONO}`,
        padX: 4,
        padY: 1,
        align,
      });
    } else if (placeBelowCompact) {
      drawPill(ctx, badgeX, badgeY + 13, `${sensorCodes(drone.sensors)}`, {
        bg: 'rgba(246, 245, 240, 0.94)',
        fg: drone.color,
        border: 'rgba(20, 21, 23, 0.16)',
        font: `600 7.5px ${FONT_MONO}`,
        padX: 3,
        padY: 1,
        align: 'center',
      });
    } else {
      const sX = align === 'left' ? rect.x + rect.w + 3 : rect.x - 3;
      drawPill(ctx, sX, p.y, `${sensorCodes(drone.sensors)}`, {
        bg: 'rgba(246, 245, 240, 0.94)',
        fg: drone.color,
        border: 'rgba(20, 21, 23, 0.16)',
        font: `600 7.5px ${FONT_MONO}`,
        padX: 3,
        padY: 1,
        align,
      });
    }

    if (batteryToolActive || isSelected) {
      const pctX = align === 'left' ? rect.x + rect.w + 4 : rect.x - 4;
      drawPill(ctx, pctX, p.y - (isCompact ? 0 : 4), `${Math.round(remainingPct)}%`, {
        bg: remainingPct <= 32 ? PALETTE.closure : PALETTE.vellum,
        fg: remainingPct <= 32 ? '#FFFFFF' : PALETTE.ink,
        border: remainingPct <= 32 ? undefined : 'rgba(20, 21, 23, 0.22)',
        font: `600 8.5px ${FONT_MONO}`,
        padX: 4,
        padY: 1.5,
        align,
      });
    }

    // Hold countdown pill
    if (activeHoldRemainingSec > 0.05) {
      const label =
        activeHoldTotalSec > 0
          ? `HOLD +${Math.round(activeHoldTotalSec)}s`
          : `HOLD ${Math.ceil(activeHoldRemainingSec)}s`;
      drawPill(ctx, p.x, p.y - r - 16, label, {
        bg: PALETTE.action,
        fg: '#FFFFFF',
        font: `600 9px ${FONT_MONO}`,
        padX: 5.5,
        padY: 2,
        shadow: true,
      });
    }
  }
}

function drawCartographicOverlays(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { transform, state, priorPlan } = input;
  const isMobile = transform.width < 640;

  // 1. Mathematically exact 1 km scale bar (width = 10 * cellPx) with alternating 250 m segments
  const barPx = transform.scale * 10;
  const barX = isMobile ? 16 : 24;
  const barY = transform.height - (isMobile ? 132 : 90);
  const segW = barPx / 4;

  ctx.save();
  const plateW = barPx + (isMobile ? 48 : 54);
  const plateH = isMobile ? 28 : 32;
  roundedRectPath(ctx, barX - 8, barY - 10, plateW, plateH, 7);
  ctx.fillStyle = 'rgba(246, 245, 240, 0.88)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(20, 21, 23, 0.12)';
  ctx.lineWidth = 1;
  ctx.stroke();

  const barH = 4.5;
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 === 0 ? PALETTE.ink : '#FFFFFF';
    ctx.fillRect(barX + i * segW, barY, segW, barH);
    ctx.strokeStyle = PALETTE.ink;
    ctx.lineWidth = 1;
    ctx.strokeRect(barX + i * segW, barY, segW, barH);
  }
  ctx.font = `600 9.5px ${FONT_MONO}`;
  ctx.fillStyle = PALETTE.ink;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('1 km', barX + barPx + 8, barY + barH / 2 + 0.5);

  if (!isMobile) {
    ctx.font = `500 8px ${FONT_MONO}`;
    ctx.fillStyle = 'rgba(20, 21, 23, 0.55)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('0', barX, barY + barH + 3.5);
    ctx.textAlign = 'center';
    ctx.fillText('500 m', barX + barPx / 2, barY + barH + 3.5);
    ctx.textAlign = 'right';
    ctx.fillText('1000', barX + barPx, barY + barH + 3.5);
  }
  ctx.restore();

  // 2. Prior route legend chip in top-right whenever Before/After & priorPlan active
  if (state.showBeforeAfter && priorPlan) {
    const chipW = 104;
    const chipH = 24;
    const chipX = transform.width - chipW - (isMobile ? 12 : 20);
    const chipY = isMobile ? 96 : 56;
    ctx.save();
    roundedRectPath(ctx, chipX, chipY, chipW, chipH, 6);
    ctx.fillStyle = 'rgba(246, 245, 240, 0.92)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(20, 21, 23, 0.14)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(20, 21, 23, 0.45)';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(chipX + 9, chipY + chipH / 2);
    ctx.lineTo(chipX + 29, chipY + chipH / 2);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = `500 9.5px ${FONT_MONO}`;
    ctx.fillStyle = PALETTE.ink;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('Prior route', chipX + 35, chipY + chipH / 2 + 0.5);
    ctx.restore();
  }
}

function drawToolPreview(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { state, transform, hoverCell, zonePreview } = input;

  if (state.activeTool === 'add_task' && hoverCell) {
    const p = transform.gridToPx(hoverCell);
    const cell = transform.scale;
    ctx.save();
    ctx.strokeStyle = PALETTE.action;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(p.x - cell / 2, p.y - cell / 2, cell, cell);
    ctx.beginPath();
    ctx.moveTo(p.x - 14, p.y);
    ctx.lineTo(p.x + 14, p.y);
    ctx.moveTo(p.x, p.y - 14);
    ctx.lineTo(p.x, p.y + 14);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = PALETTE.action;
    ctx.fill();
    const coordLabel = `${(hoverCell.x * 0.1).toFixed(1)} km, ${(hoverCell.y * 0.1).toFixed(1)} km`;
    drawPill(ctx, p.x, p.y - Math.max(18, cell / 2 + 12), `+ ${state.taskDraft.priority} · ${coordLabel}`, {
      bg: PALETTE.ink,
      fg: '#FFFFFF',
      font: `600 9px ${FONT_MONO}`,
      padX: 6,
      padY: 2.5,
      shadow: true,
    });
    ctx.restore();
  } else if (state.activeTool === 'block_zone') {
    if (zonePreview) {
      const wm = (zonePreview.xMax - zonePreview.xMin + 1) * CELL_SIZE_M;
      const hm = (zonePreview.yMax - zonePreview.yMin + 1) * CELL_SIZE_M;
      drawNoFlyZoneRect(ctx, transform, zonePreview, {
        label: `${wm} m × ${hm} m`,
        isPreview: true,
      });
    } else if (hoverCell) {
      const p = transform.gridToPx(hoverCell);
      ctx.save();
      ctx.strokeStyle = PALETTE.closure;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(p.x - transform.scale / 2, p.y - transform.scale / 2, transform.scale, transform.scale);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = PALETTE.closure;
      ctx.fill();
      ctx.restore();
    }
  }
}

export function renderAirspaceChart(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { transform, state, hoverZoneId } = input;
  ctx.save();
  ctx.clearRect(0, 0, transform.width, transform.height);

  // Layer 1: VFR Topographic Base (paper grain, minor grid, organic river + wash + streamlines, echo contours, graticule, corner brackets, A-D sectors, North arrow)
  drawTopographicBase(ctx, input);

  // Layer 2: Hatched No-Fly Closures
  const selectedZoneId = state.selectedEntity?.kind === 'zone' ? state.selectedEntity.id : null;
  for (const zone of state.noFlyZones) {
    if (!zone.active) continue;
    drawNoFlyZoneRect(ctx, transform, zone, {
      label: 'NO FLY',
      sublabel: zone.label.toUpperCase(),
      isSelected: selectedZoneId === zone.id,
      isHovered: hoverZoneId === zone.id,
    });
  }

  // Layer 3: Ghost prior routes + rounded outbound/return aerospace corridors + dirty closure tension
  drawRoutes(ctx, input);

  // Layer 4: Home depot markers
  drawDepotMarkers(ctx, input);

  // Layer 5: Ground footprints, task pins, arrival micro-badges & handoff callouts with leader ticks
  drawTasks(ctx, input);

  // Layer 6: Tactile drones, scan sweeps, hold orbits, segmented battery arcs & smart-offset ID badges
  drawDrones(ctx, input);

  // Layer 7: Conflict markers & dynamic separation calipers on top so caliper pills always read cleanly
  drawConflicts(ctx, input);

  // Layer 8: Exact 1 km scale bar & prior route legend chip
  drawCartographicOverlays(ctx, input);

  // Layer 9: Tool hover reticle / zone drag preview
  drawToolPreview(ctx, input);

  ctx.restore();
}
