import {
  CELL_SIZE_M,
  GRID_COLS,
  GRID_ROWS,
  MIN_SEPARATION_M,
  PALETTE,
  SCAN_DWELL_SEC,
} from '../../config/constants';
import { getDronePositionAtTime } from '../../engine/deconfliction';
import { formatSignedDelta, type PlanDiffSummary, type TaskHandoffRow } from '../../state/diff';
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

export function computeChartTransform(width: number, height: number): ChartTransform {
  const safeW = Math.max(width, 280);
  const safeH = Math.max(height, 240);
  const isMobile = safeW < 640;

  const padLeft = isMobile ? 22 : 42;
  const padRight = isMobile ? 22 : 42;
  const padTop = isMobile ? 48 : 54;
  const padBottom = isMobile ? 84 : 82;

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
    ctx.shadowBlur = 6;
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

function drawHaloText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  opts?: {
    font?: string;
    fill?: string;
    halo?: string;
    haloWidth?: number;
    align?: CanvasTextAlign;
    baseline?: CanvasTextBaseline;
  },
) {
  ctx.save();
  ctx.font = opts?.font ?? `600 11.5px ${FONT_SANS}`;
  ctx.textAlign = opts?.align ?? 'center';
  ctx.textBaseline = opts?.baseline ?? 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  ctx.strokeStyle = opts?.halo ?? 'rgba(246, 245, 240, 0.92)';
  ctx.lineWidth = opts?.haloWidth ?? 3.5;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = opts?.fill ?? PALETTE.ink;
  ctx.fillText(text, x, y);
  ctx.restore();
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

function getLiveDroneTelemetry(plan: DronePlan, drone: DroneSpec, t: number) {
  let distanceCells = 0;
  let scansDone = 0;
  let activeHoldRemainingSec = 0;

  for (const seg of plan.segments) {
    if (t <= seg.startSec) break;
    const frac = seg.endSec > seg.startSec ? clamp((t - seg.startSec) / (seg.endSec - seg.startSec), 0, 1) : 1;
    if (seg.kind === 'transit' || seg.kind === 'return') {
      distanceCells += Math.hypot(seg.to.x - seg.from.x, seg.to.y - seg.from.y) * frac;
    } else if (seg.kind === 'scan') {
      scansDone += frac;
    } else if (seg.kind === 'hold' && t >= seg.startSec && t < seg.endSec) {
      activeHoldRemainingSec = Math.max(0, seg.endSec - t);
    }
  }

  const distKm = (distanceCells * CELL_SIZE_M) / 1000;
  const whUsed = distKm * drone.burnWhPerKm + scansDone * drone.scanWh;
  const pct = clamp(drone.initialChargePct - (whUsed / drone.batteryWh) * 100, 0, 100);
  return { remainingPct: pct, activeHoldRemainingSec };
}

function drawTopographicBase(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { transform, state } = input;
  const { width, height, scale, offsetX, offsetY } = transform;

  // 1. Warm Drafting Vellum background
  ctx.fillStyle = PALETTE.vellum;
  ctx.fillRect(0, 0, width, height);

  // 2. Flood water polygon (extend edge vertices cleanly past viewport edges at any aspect ratio)
  const river = state.scenario.riverPolygon;
  const bleedCells = Math.ceil(Math.max(width, height) / Math.max(scale, 1)) + 8;
  if (river.length >= 3) {
    ctx.save();
    ctx.beginPath();
    river.forEach((pt, i) => {
      let gx = pt.x;
      let gy = pt.y;
      if (gx === 0) gx = -bleedCells;
      else if (gx === GRID_COLS - 1) gx = GRID_COLS + bleedCells;
      if (gy === 0) gy = -bleedCells;
      else if (gy === GRID_ROWS - 1) gy = GRID_ROWS + bleedCells;
      const p = transform.gridToPx({ x: gx, y: gy });
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
    ctx.fillStyle = PALETTE.water;
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = '#7FB8CA';
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Subtle aeronautical water flow lines inside river
    ctx.clip();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    for (let i = -height; i < width + height; i += 22) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i - height * 0.16, height);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 3. Topographic contour polylines (smooth quadratic midpoint curves)
  ctx.save();
  ctx.strokeStyle = PALETTE.contour;
  ctx.lineWidth = 1.25;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const poly of state.scenario.contourPolylines) {
    if (poly.length < 2) continue;
    const pts = poly.map((c) => {
      let gx = c.x;
      let gy = c.y;
      if (gx === 0) gx = -bleedCells;
      else if (gx === GRID_COLS - 1) gx = GRID_COLS + bleedCells;
      if (gy === 0) gy = -bleedCells;
      else if (gy === GRID_ROWS - 1) gy = GRID_ROWS + bleedCells;
      return transform.gridToPx({ x: gx, y: gy });
    });
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) / 2;
      const my = (pts[i].y + pts[i + 1].y) / 2;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  }
  ctx.restore();

  // 4. Subtle 100 m minor grid ticks (only when cell size >= 14px)
  if (scale >= 14) {
    ctx.save();
    ctx.strokeStyle = '#EAE7DD';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    for (let x = 0; x <= GRID_COLS; x++) {
      const px = Math.round(offsetX + x * scale) + 0.5;
      ctx.moveTo(px, offsetY);
      ctx.lineTo(px, offsetY + GRID_ROWS * scale);
    }
    for (let y = 0; y <= GRID_ROWS; y++) {
      const py = Math.round(offsetY + y * scale) + 0.5;
      ctx.moveTo(offsetX, py);
      ctx.lineTo(offsetX + GRID_COLS * scale, py);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 5. Crisp 1 km major grid lines every 10 cells
  ctx.save();
  ctx.strokeStyle = '#DDD9CE';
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

  // Outer registration ticks & JetBrains Mono sector labels
  ctx.font = `500 9.5px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(20, 21, 23, 0.45)';
  const labelTopY = Math.max(46, offsetY - 10);
  const labelLeftX = Math.max(6, offsetX - 8);
  const isCompact = width < 520;

  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  for (let x = 0; x < GRID_COLS; x += 10) {
    const px = offsetX + (x + 0.5) * scale;
    const km = x / 10;
    ctx.fillText(`${km} km`, px + 4, labelTopY + 1);
  }

  if (!isCompact) {
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let y = 0; y < GRID_ROWS; y += 10) {
      const py = offsetY + (y + 0.5) * scale;
      const km = y / 10;
      ctx.fillText(`${km}`, labelLeftX, py);
    }
  } else {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    for (let y = 0; y < GRID_ROWS; y += 10) {
      const py = offsetY + (y + 0.5) * scale;
      const km = y / 10;
      if (km > 0) ctx.fillText(`${km} km`, 6, py - 3);
    }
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
  // Exact 14% fill
  ctx.fillStyle = opts.isPreview ? 'rgba(217, 45, 32, 0.11)' : 'rgba(217, 45, 32, 0.14)';
  ctx.fillRect(x, y, w, h);

  // 45° diagonal hatch pattern clipped to rect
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

  // Dashed perimeter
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

  // Centered JetBrains Mono pill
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
        bg: 'rgba(246, 245, 240, 0.92)',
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

function drawPolylineWithChevrons(
  ctx: CanvasRenderingContext2D,
  pts: { x: number; y: number }[],
  progress: number,
  color: string,
  lineWidth: number,
  isSelected: boolean,
) {
  if (pts.length < 2 || progress <= 0) return;

  // Compute cumulative lengths
  const cumLen: number[] = [0];
  let totalLen = 0;
  for (let i = 1; i < pts.length; i++) {
    totalLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    cumLen.push(totalLen);
  }
  if (totalLen <= 0.5) return;

  const targetLen = totalLen * clamp(progress, 0, 1);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  let lastPt = pts[0];
  for (let i = 1; i < pts.length; i++) {
    if (cumLen[i] <= targetLen) {
      ctx.lineTo(pts[i].x, pts[i].y);
      lastPt = pts[i];
    } else {
      const segLen = cumLen[i] - cumLen[i - 1];
      const frac = segLen > 0 ? (targetLen - cumLen[i - 1]) / segLen : 0;
      const ix = pts[i - 1].x + (pts[i].x - pts[i - 1].x) * frac;
      const iy = pts[i - 1].y + (pts[i].y - pts[i - 1].y) * frac;
      ctx.lineTo(ix, iy);
      lastPt = { x: ix, y: iy };
      break;
    }
  }

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Soft white keyline halo under selected route for crisp figure-ground
  if (isSelected) {
    ctx.strokeStyle = 'rgba(246, 245, 240, 0.9)';
    ctx.lineWidth = lineWidth + 4;
    ctx.stroke();
  } else {
    ctx.strokeStyle = 'rgba(246, 245, 240, 0.55)';
    ctx.lineWidth = lineWidth + 2;
    ctx.stroke();
  }

  ctx.strokeStyle = color;
  ctx.lineWidth = isSelected ? lineWidth + 0.8 : lineWidth;
  ctx.stroke();

  // Leading-edge drafting tip while animating
  if (progress > 0.02 && progress < 0.995) {
    ctx.beginPath();
    ctx.arc(lastPt.x, lastPt.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  // Directional chevrons along longer legs (skip near corners so turns stay crisp)
  const chevronSpacing = 92;
  let nextChevron = 48;
  for (let i = 1; i < pts.length; i++) {
    const startD = cumLen[i - 1];
    const endD = cumLen[i];
    if (startD >= targetLen) break;
    const clampedEnd = Math.min(endD, targetLen);
    const segLen = endD - startD;
    if (segLen < 32) continue;
    const ux = (pts[i].x - pts[i - 1].x) / segLen;
    const uy = (pts[i].y - pts[i - 1].y) / segLen;

    while (nextChevron <= clampedEnd - 16) {
      const local = nextChevron - startD;
      if (local < 14 || segLen - local < 14) {
        nextChevron += 18;
        continue;
      }
      const cx = pts[i - 1].x + ux * local;
      const cy = pts[i - 1].y + uy * local;
      const size = 4.2;
      const px = -uy;
      const py = ux;

      ctx.beginPath();
      ctx.moveTo(cx - ux * size + px * size * 0.85, cy - uy * size + py * size * 0.85);
      ctx.lineTo(cx + ux * size * 0.6, cy + uy * size * 0.6);
      ctx.lineTo(cx - ux * size - px * size * 0.85, cy - uy * size - py * size * 0.85);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.75;
      ctx.stroke();

      nextChevron += chevronSpacing;
    }
  }

  ctx.restore();
}

function drawRoutes(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { state, activePlan, priorPlan, diff, transform, routeAnimElapsedMs, reducedMotion } = input;
  const selectedDroneId = state.selectedEntity?.kind === 'drone' ? state.selectedEntity.id : null;
  const activeZones = state.noFlyZones.filter((z) => z.active);

  // 1. Prior ghost routes (when Before/After is on)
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
      ctx.strokeStyle = drone.color;
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      priorDronePlan.waypoints.forEach((wp, i) => {
        const p = transform.gridToPx(wp);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    }
    ctx.restore();
  }

  // 2. Active routes with staggered 650ms animation ONLY for changed drones
  for (const drone of state.drones) {
    const plan = activePlan.dronePlans[drone.id];
    if (!plan || plan.waypoints.length < 2) continue;

    const progress = computeDroneAnimationProgress(drone.id, diff, routeAnimElapsedMs, reducedMotion);
    const pts = plan.waypoints.map((wp) => transform.gridToPx(wp));
    const isSelected = selectedDroneId === drone.id;

    drawPolylineWithChevrons(ctx, pts, progress, drone.color, 2.5, isSelected);

    // 3. Live Perturbation Tension: highlight segments crossing active closures while dirty
    if (state.isDirty && activeZones.length > 0 && progress > 0) {
      ctx.save();
      ctx.strokeStyle = PALETTE.closure;
      ctx.lineWidth = 2.6;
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
    const s = 6.5;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - s);
    ctx.lineTo(p.x + s, p.y);
    ctx.lineTo(p.x, p.y + s);
    ctx.lineTo(p.x - s, p.y);
    ctx.closePath();
    ctx.fillStyle = PALETTE.vellum;
    ctx.fill();
    ctx.lineWidth = 1.75;
    ctx.strokeStyle = drone.color;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2);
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
    // Crisp thermal crosshair + flame drop center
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
    // Camera aperture circle + center dot
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.56, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.22, 0, Math.PI * 2);
    ctx.fill();
  } else if (sensor === 'lidar') {
    // Horizontal scan lines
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
    // Relay radio arcs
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
    reducedMotion: boolean;
  },
) {
  const isCompact = opts.canvasWidth < 520;
  const r = opts.isSelected
    ? isCompact ? 8.5 : 11
    : task.priority === 'P1'
      ? isCompact ? 7.5 : 10
      : isCompact ? 6.5 : 9;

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

  // Main pin disc
  ctx.save();
  ctx.shadowColor = 'rgba(20, 21, 23, 0.14)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1.5;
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

  // Sensor glyph inside pin
  const glyphColor =
    task.priority === 'P1' ? '#FFFFFF' : task.priority === 'P2' ? PALETTE.ink : '#5C5951';
  drawSensorGlyph(ctx, task.requiredSensor, p.x, p.y, 7.2, glyphColor);

  // Completed check stamp on top-right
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

  // Unassigned / missed warning dot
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

  // Task name label (keep clear of canvas edges & avoid crowding compact rows)
  const nearBottom = p.y > opts.canvasHeight - 108;
  const placeAbove = nearBottom || (isCompact && task.priority === 'P2' && p.x < opts.canvasWidth * 0.4);
  const labelY = placeAbove ? p.y - r - (isCompact ? 8 : 10) : p.y + r + (isCompact ? 9 : 11);
  const labelText = task.priority === 'P1' ? `P1 ${task.name}` : task.name;
  let align: CanvasTextAlign = 'center';
  let labelX = p.x;
  if (p.x < 72) {
    align = 'left';
    labelX = p.x - r;
  } else if (p.x > opts.canvasWidth - 72) {
    align = 'right';
    labelX = p.x + r;
  }

  drawHaloText(ctx, labelText, labelX, labelY, {
    font: `600 ${isCompact ? 9.5 : 11}px ${FONT_SANS}`,
    fill: PALETTE.ink,
    align,
  });

  // On-map Before/After callout chips
  if (opts.showBeforeAfter && opts.hasPriorPlan && opts.diffRow) {
    const pillY = nearBottom ? p.y - r - 28 : p.y - r - 13;
    let pillX = p.x + 18;
    let pillAlign: 'center' | 'left' | 'right' = 'left';
    if (p.x > opts.canvasWidth - 100) {
      pillX = p.x - 16;
      pillAlign = 'right';
    }

    if (opts.diffRow.status === 'added' && opts.diffRow.afterArrivalSec !== null) {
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
      if (deltaLabel) {
        drawPill(ctx, pillX, pillY, deltaLabel, {
          bg: PALETTE.ink,
          fg: '#FFFFFF',
          font: `600 9.5px ${FONT_MONO}`,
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

  // Perpendicular end-ticks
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
  // Offset pill cleanly perpendicular to the caliper so it never covers drone tokens or conflict time tag
  const offDist = len < 60 ? 58 : 42;
  const labelX = len > 1 ? mx + (-dy / len) * offDist : mx - offDist;
  const labelY = len > 1 ? my + (dx / len) * offDist - 12 : my - offDist;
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

    // Draw live caliper when conflict is selected or scrubber is within ±20s
    if (isSelected || nearInTime) {
      drawConflictCaliper(ctx, conflict, input);
    }

    // Pulse ring on unresolved conflicts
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

    // Diamond conflict pin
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

    // Inner exclamation or tick
    ctx.fillStyle = conflict.resolved ? PALETTE.ink : '#FFFFFF';
    ctx.font = `700 9.5px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(conflict.resolved ? '↔' : '!', p.x, p.y + 0.5);
    ctx.restore();

    // Compact time tag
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

function drawQuadcopterIcon(ctx: CanvasRenderingContext2D, cx: number, cy: number, color: string) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  const arm = 5.2;
  ctx.beginPath();
  ctx.moveTo(cx - arm, cy - arm);
  ctx.lineTo(cx + arm, cy + arm);
  ctx.moveTo(cx + arm, cy - arm);
  ctx.lineTo(cx - arm, cy + arm);
  ctx.stroke();

  const rotors = [
    [cx - arm, cy - arm],
    [cx + arm, cy - arm],
    [cx - arm, cy + arm],
    [cx + arm, cy + arm],
  ];
  for (const [rx, ry] of rotors) {
    ctx.beginPath();
    ctx.arc(rx, ry, 2.3, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(cx, cy, 2, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function drawDrones(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { state, activePlan, transform, hoverDroneId, clockMs, reducedMotion } = input;
  const selectedDroneId = state.selectedEntity?.kind === 'drone' ? state.selectedEntity.id : null;
  const t = state.playback.currentTimeSec;
  const batteryToolActive = state.activeTool === 'battery';

  const isCompact = transform.width < 520;
  for (const drone of state.drones) {
    const plan = activePlan.dronePlans[drone.id];
    const pos = getDronePositionAtTime(plan, drone.depot, t);
    const p = transform.gridToPx(pos);
    const { remainingPct, activeHoldRemainingSec } = getLiveDroneTelemetry(plan, drone, t);
    const isSelected = selectedDroneId === drone.id;
    const isHovered = hoverDroneId === drone.id;
    const r = isCompact ? 10 : 13.5;

    // Hold pulse ring when holding at launch or waypoint
    if (activeHoldRemainingSec > 0.05) {
      const pulse = reducedMotion ? 0.4 : (clockMs % 1200) / 1200;
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 4 + pulse * 10, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(249, 102, 44, ${(1 - pulse) * 0.7})`;
      ctx.lineWidth = 1.75;
      ctx.stroke();
      ctx.restore();
    }

    // Battery tool hover ring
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
      ctx.arc(p.x, p.y, r + 6.5, 0, Math.PI * 2);
      ctx.strokeStyle = isSelected ? PALETTE.ink : 'rgba(20, 21, 23, 0.35)';
      ctx.lineWidth = isSelected ? 2 : 1.5;
      ctx.stroke();
      ctx.restore();
    }

    // Aviation token body
    ctx.save();
    ctx.shadowColor = 'rgba(20, 21, 23, 0.16)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = drone.color;
    ctx.stroke();
    ctx.restore();

    // Radial battery arc around outer perimeter
    const arcR = r + 3.5;
    const startAngle = -Math.PI / 2;
    const sweep = (remainingPct / 100) * Math.PI * 2;
    const battColor = remainingPct <= 20 ? PALETTE.closure : remainingPct <= 35 ? '#D97706' : drone.color;
    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, arcR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(20, 21, 23, 0.12)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.x, p.y, arcR, startAngle, startAngle + sweep);
    ctx.strokeStyle = battColor;
    ctx.lineWidth = 2.25;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();

    // 4-rotor icon
    drawQuadcopterIcon(ctx, p.x, p.y, drone.color);

    // Bold JetBrains Mono ID badge + tiny sensor pill beside token
    const placeLeft = p.x > transform.width - 108;
    const badgeX = placeLeft ? p.x - r - (isCompact ? 5 : 8) : p.x + r + (isCompact ? 5 : 8);
    const align: 'left' | 'right' = placeLeft ? 'right' : 'left';
    const rect = drawPill(ctx, badgeX, isCompact ? p.y : p.y - 4, drone.id, {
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

    // Subtle battery readout when battery tool active or selected
    if (batteryToolActive || isSelected) {
      const pctX = align === 'left' ? rect.x + rect.w + 4 : rect.x - 4;
      drawPill(ctx, pctX, p.y - 4, `${Math.round(remainingPct)}%`, {
        bg: remainingPct <= 32 ? PALETTE.closure : PALETTE.vellum,
        fg: remainingPct <= 32 ? '#FFFFFF' : PALETTE.ink,
        border: remainingPct <= 32 ? undefined : 'rgba(20, 21, 23, 0.22)',
        font: `600 8.5px ${FONT_MONO}`,
        padX: 4,
        padY: 1.5,
        align,
      });
    }

    // Hold countdown badge
    if (activeHoldRemainingSec > 0.05) {
      drawPill(ctx, p.x, p.y - r - 13, `HOLD ${Math.ceil(activeHoldRemainingSec)}s`, {
        bg: PALETTE.action,
        fg: '#FFFFFF',
        font: `600 9px ${FONT_MONO}`,
        padX: 5,
        padY: 2,
        shadow: true,
      });
    }
  }
}

function drawCartographicOverlays(ctx: CanvasRenderingContext2D, input: ChartRenderInput) {
  const { transform, state, priorPlan } = input;
  const isMobile = transform.width < 640;

  // 1. Aeronautical 1 km scale bar in bottom-left margin (above CommandDock on mobile & desktop)
  const barPx = transform.scale * 10;
  const barX = isMobile ? 16 : 24;
  const barY = transform.height - (isMobile ? 132 : 86);
  const segW = barPx / 4;

  ctx.save();
  // Subtle backdrop plate for readability over rivers/contours
  roundedRectPath(ctx, barX - 8, barY - 12, barPx + 48, 26, 6);
  ctx.fillStyle = 'rgba(246, 245, 240, 0.86)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(20, 21, 23, 0.1)';
  ctx.lineWidth = 1;
  ctx.stroke();

  const barH = 4;
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 === 0 ? PALETTE.ink : '#FFFFFF';
    ctx.fillRect(barX + i * segW, barY, segW, barH);
    ctx.strokeStyle = PALETTE.ink;
    ctx.lineWidth = 1;
    ctx.strokeRect(barX + i * segW, barY, segW, barH);
  }
  ctx.font = `500 9.5px ${FONT_MONO}`;
  ctx.fillStyle = PALETTE.ink;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('1 km', barX + barPx + 8, barY + barH / 2 + 0.5);
  ctx.restore();

  // 2. Tiny '--- Prior route' legend chip in top-right whenever Before/After & priorPlan active
  if (state.showBeforeAfter && priorPlan) {
    const chipW = 104;
    const chipH = 24;
    const chipX = transform.width - chipW - (isMobile ? 12 : 20);
    const chipY = isMobile ? 52 : 56;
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

    // Crosshair lines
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
      ctx.strokeRect(
        p.x - transform.scale / 2,
        p.y - transform.scale / 2,
        transform.scale,
        transform.scale,
      );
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

  // Layer 1: Topographic Base (Vellum, River, Contours, Grid, Sector labels)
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

  // Layer 3: Ghost prior routes & active animated routes (with dirty closure tension)
  drawRoutes(ctx, input);

  // Layer 4: Home depot markers
  drawDepotMarkers(ctx, input);

  // Layer 5: Conflict markers & dynamic separation calipers
  drawConflicts(ctx, input);

  // Layer 6: Task pins, sensor glyphs, completion ripples & before/after callout pills
  drawTasks(ctx, input);

  // Layer 7: Live animated drone silhouettes, battery arcs & ID badges
  drawDrones(ctx, input);

  // Layer 8: Cartographic scale bar & prior route legend chip
  drawCartographicOverlays(ctx, input);

  // Layer 9: Interactive tool hover reticle / zone drag preview
  drawToolPreview(ctx, input);

  ctx.restore();
}
