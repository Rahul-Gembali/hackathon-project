import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { GRID_COLS, GRID_ROWS } from '../../config/constants';
import { getDronePositionAtTime } from '../../engine/deconfliction';
import {
  getActiveDiff,
  getActivePlan,
  getCompletedTaskIdsAtTime,
  getPriorPlanForActiveMode,
  missionStore,
  type MissionStoreState,
} from '../../state/missionStore';
import type { DroneId, GridCoord } from '../../types/kestrel';
import {
  computeChartTransform,
  renderAirspaceChart,
  ROUTE_ANIM_DURATION_MS,
  ROUTE_ANIM_STAGGER_MS,
  type ChartTransform,
  type ZonePreview,
} from './chartRender';

export interface AirspaceCanvasHandle {
  gridToClientPx: (coord: GridCoord) => { x: number; y: number } | null;
}

export interface AirspaceCanvasProps {
  className?: string;
  onAnchorPositionChange?: (pos: { x: number; y: number } | null) => void;
}

type HitResult =
  | { kind: 'conflict'; id: string }
  | { kind: 'drone'; id: DroneId }
  | { kind: 'task'; id: string }
  | { kind: 'zone'; id: string }
  | null;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function getSelectedEntityCoord(state: MissionStoreState): GridCoord | null {
  const sel = state.selectedEntity;
  if (!sel) return null;
  const activePlan = getActivePlan(state);

  if (sel.kind === 'task') {
    const task = state.tasks.find((t) => t.id === sel.id);
    return task ? task.coord : null;
  }
  if (sel.kind === 'drone') {
    const drone = state.drones.find((d) => d.id === sel.id);
    if (!drone) return null;
    return getDronePositionAtTime(
      activePlan.dronePlans[drone.id],
      drone.depot,
      state.playback.currentTimeSec,
    );
  }
  if (sel.kind === 'conflict') {
    const conflict = activePlan.conflicts.find((c) => c.id === sel.id);
    return conflict ? conflict.coord : null;
  }
  if (sel.kind === 'zone') {
    const zone = state.noFlyZones.find((z) => z.id === sel.id);
    if (!zone) return null;
    return { x: (zone.xMin + zone.xMax) / 2, y: (zone.yMin + zone.yMax) / 2 };
  }
  return null;
}

function hitTest(
  px: number,
  py: number,
  state: MissionStoreState,
  transform: ChartTransform,
): HitResult {
  const activePlan = getActivePlan(state);
  const t = state.playback.currentTimeSec;

  // 1. Conflict pin (18px radius)
  let bestConflict: { id: string; d: number } | null = null;
  for (const conflict of activePlan.conflicts) {
    const cp = transform.gridToPx(conflict.coord);
    const d = Math.hypot(px - cp.x, py - cp.y);
    if (d <= 18 && (!bestConflict || d < bestConflict.d)) {
      bestConflict = { id: conflict.id, d };
    }
  }
  if (bestConflict) return { kind: 'conflict', id: bestConflict.id };

  // 2. Drone token (20px radius)
  let bestDrone: { id: DroneId; d: number } | null = null;
  for (const drone of state.drones) {
    const pos = getDronePositionAtTime(activePlan.dronePlans[drone.id], drone.depot, t);
    const dp = transform.gridToPx(pos);
    const d = Math.hypot(px - dp.x, py - dp.y);
    if (d <= 20 && (!bestDrone || d < bestDrone.d)) {
      bestDrone = { id: drone.id, d };
    }
  }
  if (bestDrone) return { kind: 'drone', id: bestDrone.id };

  // 3. Task pin (18px radius)
  let bestTask: { id: string; d: number } | null = null;
  for (const task of state.tasks) {
    const tp = transform.gridToPx(task.coord);
    const d = Math.hypot(px - tp.x, py - tp.y);
    if (d <= 18 && (!bestTask || d < bestTask.d)) {
      bestTask = { id: task.id, d };
    }
  }
  if (bestTask) return { kind: 'task', id: bestTask.id };

  // 4. No-Fly Zone rectangle (reverse order so newest drawn closure wins)
  for (let i = state.noFlyZones.length - 1; i >= 0; i--) {
    const zone = state.noFlyZones[i];
    if (!zone.active) continue;
    const tl = transform.gridToPx({ x: zone.xMin - 0.5, y: zone.yMin - 0.5 });
    const br = transform.gridToPx({ x: zone.xMax + 0.5, y: zone.yMax + 0.5 });
    if (px >= tl.x && px <= br.x && py >= tl.y && py <= br.y) {
      return { kind: 'zone', id: zone.id };
    }
  }

  return null;
}

function makeCenteredTapZone(center: GridCoord): ZonePreview {
  const xMin = clamp(center.x - 2, 0, GRID_COLS - 4);
  const yMin = clamp(center.y - 1, 0, GRID_ROWS - 3);
  return { xMin, xMax: xMin + 3, yMin, yMax: yMin + 2 };
}

export const AirspaceCanvas = forwardRef<AirspaceCanvasHandle, AirspaceCanvasProps>(
  function AirspaceCanvas({ className, onAnchorPositionChange }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const transformRef = useRef<ChartTransform>(computeChartTransform(1024, 640));
    const [cursor, setCursor] = useState<string>('default');

    const reducedMotionRef = useRef<boolean>(false);
    const lastRevisionRef = useRef<number>(missionStore.getState().planRevision);
    const animStartMsRef = useRef<number>(performance.now());
    const lastFrameMsRef = useRef<number>(performance.now());
    const rafIdRef = useRef<number | null>(null);
    const needsDrawRef = useRef<boolean>(true);
    const lastAnchorRef = useRef<{ x: number; y: number } | null>(null);

    const hoverCellRef = useRef<GridCoord | null>(null);
    const hoverHitRef = useRef<HitResult>(null);
    const dragStartCellRef = useRef<GridCoord | null>(null);
    const dragPointerIdRef = useRef<number | null>(null);
    const zonePreviewRef = useRef<ZonePreview | null>(null);

    const onAnchorRef = useRef(onAnchorPositionChange);
    onAnchorRef.current = onAnchorPositionChange;

    useImperativeHandle(ref, () => ({
      gridToClientPx(coord: GridCoord) {
        const canvas = canvasRef.current;
        if (!canvas) return null;
        const rect = canvas.getBoundingClientRect();
        const pt = transformRef.current.gridToPx(coord);
        return { x: rect.left + pt.x, y: rect.top + pt.y };
      },
    }));

    useEffect(() => {
      const media = window.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotionRef.current = media.matches;
      const handleMotionChange = (e: MediaQueryListEvent) => {
        reducedMotionRef.current = e.matches;
        needsDrawRef.current = true;
      };
      media.addEventListener('change', handleMotionChange);

      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) {
        return () => media.removeEventListener('change', handleMotionChange);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return () => media.removeEventListener('change', handleMotionChange);
      }

      const resizeCanvas = () => {
        const rect = container.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const cssW = Math.max(1, Math.floor(rect.width));
        const cssH = Math.max(1, Math.floor(rect.height));
        canvas.width = Math.max(1, Math.round(cssW * dpr));
        canvas.height = Math.max(1, Math.round(cssH * dpr));
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        transformRef.current = computeChartTransform(cssW, cssH);
        needsDrawRef.current = true;
      };

      const emitAnchor = (state: MissionStoreState) => {
        const cb = onAnchorRef.current;
        if (!cb) return;
        const coord = getSelectedEntityCoord(state);
        if (!coord) {
          if (lastAnchorRef.current !== null) {
            lastAnchorRef.current = null;
            cb(null);
          }
          return;
        }
        const rect = canvas.getBoundingClientRect();
        const pt = transformRef.current.gridToPx(coord);
        const next = { x: Math.round(rect.left + pt.x), y: Math.round(rect.top + pt.y) };
        const prev = lastAnchorRef.current;
        if (!prev || prev.x !== next.x || prev.y !== next.y) {
          lastAnchorRef.current = next;
          cb(next);
        }
      };

      const drawFrame = (nowMs: number) => {
        const state = missionStore.getState();
        const activePlan = getActivePlan(state);
        const priorPlan = getPriorPlanForActiveMode(state);
        const diff = getActiveDiff(state);
        const completedTaskIds = getCompletedTaskIdsAtTime(activePlan, state.playback.currentTimeSec);
        const elapsedMs = reducedMotionRef.current ? Infinity : nowMs - animStartMsRef.current;
        const hover = hoverHitRef.current;

        renderAirspaceChart(ctx, {
          state,
          activePlan,
          priorPlan,
          diff,
          completedTaskIds,
          transform: transformRef.current,
          routeAnimElapsedMs: elapsedMs,
          reducedMotion: reducedMotionRef.current,
          clockMs: nowMs,
          hoverCell: hoverCellRef.current,
          hoverDroneId: hover?.kind === 'drone' ? hover.id : null,
          hoverTaskId: hover?.kind === 'task' ? hover.id : null,
          hoverConflictId: hover?.kind === 'conflict' ? hover.id : null,
          hoverZoneId: hover?.kind === 'zone' ? hover.id : null,
          zonePreview: zonePreviewRef.current,
        });

        emitAnchor(state);

        // Decide whether we need another continuous animation frame
        const changedCount = diff.changedDroneIds.length;
        const animTotalMs =
          changedCount > 0 ? (changedCount - 1) * ROUTE_ANIM_STAGGER_MS + ROUTE_ANIM_DURATION_MS : 0;
        const isRouteAnimating = !reducedMotionRef.current && elapsedMs < animTotalMs;
        const hasUnresolvedConflict =
          !reducedMotionRef.current && activePlan.conflicts.some((c) => !c.resolved);
        const hasActiveHold =
          !reducedMotionRef.current &&
          state.drones.some((d) =>
            activePlan.dronePlans[d.id].segments.some(
              (s) =>
                s.kind === 'hold' &&
                state.playback.currentTimeSec >= s.startSec &&
                state.playback.currentTimeSec < s.endSec,
            ),
          );

        // Keep ambient motion flowing (river streamlines, outbound chevron pips, scan sweeps) unless reduced motion
        const wantsAmbientMotion = !reducedMotionRef.current && !document.hidden;

        return wantsAmbientMotion || isRouteAnimating || hasUnresolvedConflict || hasActiveHold;
      };

      let isStepping = false;
      const startLoop = () => {
        if (rafIdRef.current !== null || isStepping) return;
        lastFrameMsRef.current = performance.now();
        const step = (nowMs: number) => {
          rafIdRef.current = null;
          isStepping = true;
          const dt = clamp((nowMs - lastFrameMsRef.current) / 1000, 0, 0.1);
          lastFrameMsRef.current = nowMs;

          const state = missionStore.getState();
          if (state.playback.isPlaying) {
            missionStore.tickPlayback(dt);
            needsDrawRef.current = true;
          }

          let keepRunning = false;
          if (needsDrawRef.current) {
            needsDrawRef.current = false;
            keepRunning = drawFrame(nowMs);
          }

          isStepping = false;
          if (keepRunning || missionStore.getState().playback.isPlaying) {
            needsDrawRef.current = true;
            rafIdRef.current = requestAnimationFrame(step);
          }
        };
        rafIdRef.current = requestAnimationFrame(step);
      };

      const scheduleRedraw = () => {
        needsDrawRef.current = true;
        startLoop();
      };

      // Initial resize + render (also animates initial routes cleanly if motion allowed)
      resizeCanvas();
      animStartMsRef.current = performance.now();
      scheduleRedraw();

      const resizeObserver = new ResizeObserver(() => {
        resizeCanvas();
        scheduleRedraw();
      });
      resizeObserver.observe(container);

      const unsubscribe = missionStore.subscribe(() => {
        const next = missionStore.getState();
        if (next.planRevision !== lastRevisionRef.current) {
          lastRevisionRef.current = next.planRevision;
          animStartMsRef.current = performance.now();
        }
        scheduleRedraw();
      });

      const handleKeyDown = (e: KeyboardEvent) => {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        const isEditable =
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'BUTTON' ||
          target?.isContentEditable;

        if (e.key === 'Escape') {
          dragStartCellRef.current = null;
          dragPointerIdRef.current = null;
          zonePreviewRef.current = null;
          missionStore.setActiveTool('inspect');
          missionStore.selectEntity(null);
          scheduleRedraw();
        } else if (e.code === 'Space' && !isEditable) {
          e.preventDefault();
          const cur = missionStore.getState();
          missionStore.setPlaying(!cur.playback.isPlaying);
        }
      };
      window.addEventListener('keydown', handleKeyDown);

      const handleVisibilityChange = () => {
        if (!document.hidden) scheduleRedraw();
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);

      // Expose redraw hook on internal closure ref
      scheduleRef.current = scheduleRedraw;

      return () => {
        if (rafIdRef.current !== null) cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
        scheduleRef.current = () => {};
        resizeObserver.disconnect();
        unsubscribe();
        window.removeEventListener('keydown', handleKeyDown);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        media.removeEventListener('change', handleMotionChange);
      };
    }, []);

    const scheduleRef = useRef<() => void>(() => {});

    const getCanvasLocalPos = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    const updateCursor = (next: string) => {
      setCursor((prev) => (prev === next ? prev : next));
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const { x, y } = getCanvasLocalPos(e);
      const state = missionStore.getState();
      const snapped = transformRef.current.pxToGrid(x, y);
      hoverCellRef.current = snapped;

      if (state.activeTool === 'block_zone' && dragStartCellRef.current && dragPointerIdRef.current === e.pointerId) {
        const start = dragStartCellRef.current;
        zonePreviewRef.current = {
          xMin: Math.min(start.x, snapped.x),
          xMax: Math.max(start.x, snapped.x),
          yMin: Math.min(start.y, snapped.y),
          yMax: Math.max(start.y, snapped.y),
        };
        hoverHitRef.current = null;
        updateCursor('crosshair');
        scheduleRef.current();
        return;
      }

      if (state.activeTool === 'add_task' || state.activeTool === 'block_zone') {
        hoverHitRef.current = null;
        updateCursor('crosshair');
        scheduleRef.current();
        return;
      }

      const hit = hitTest(x, y, state, transformRef.current);
      hoverHitRef.current = hit;
      if (state.activeTool === 'battery') {
        updateCursor(hit?.kind === 'drone' ? 'pointer' : 'default');
      } else {
        updateCursor(hit ? 'pointer' : 'default');
      }
      scheduleRef.current();
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const { x, y } = getCanvasLocalPos(e);
      const state = missionStore.getState();
      const snapped = transformRef.current.pxToGrid(x, y);
      hoverCellRef.current = snapped;

      if (state.activeTool === 'block_zone') {
        e.currentTarget.setPointerCapture(e.pointerId);
        dragStartCellRef.current = snapped;
        dragPointerIdRef.current = e.pointerId;
        zonePreviewRef.current = {
          xMin: snapped.x,
          xMax: snapped.x,
          yMin: snapped.y,
          yMax: snapped.y,
        };
        scheduleRef.current();
        return;
      }

      if (state.activeTool === 'add_task') {
        missionStore.addTaskAt(snapped);
        scheduleRef.current();
        return;
      }

      const hit = hitTest(x, y, state, transformRef.current);
      if (state.activeTool === 'battery') {
        if (hit?.kind === 'drone') {
          missionStore.selectEntity({ kind: 'drone', id: hit.id });
        } else {
          missionStore.selectEntity(null);
        }
        scheduleRef.current();
        return;
      }

      // Inspect tool
      if (!hit) {
        missionStore.selectEntity(null);
      } else if (hit.kind === 'task') {
        const alreadySelected =
          state.selectedEntity?.kind === 'task' && state.selectedEntity.id === hit.id;
        if (alreadySelected || e.shiftKey) {
          missionStore.cycleTaskPriority(hit.id);
        } else {
          missionStore.selectEntity({ kind: 'task', id: hit.id });
        }
      } else {
        missionStore.selectEntity(hit);
      }
      scheduleRef.current();
    };

    const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const state = missionStore.getState();
      if (
        state.activeTool === 'block_zone' &&
        dragStartCellRef.current &&
        dragPointerIdRef.current === e.pointerId
      ) {
        const { x, y } = getCanvasLocalPos(e);
        const end = transformRef.current.pxToGrid(x, y);
        const start = dragStartCellRef.current;
        const dx = Math.abs(end.x - start.x);
        const dy = Math.abs(end.y - start.y);
        const rect: ZonePreview =
          dx < 1 && dy < 1
            ? makeCenteredTapZone(start)
            : {
                xMin: Math.min(start.x, end.x),
                xMax: Math.max(start.x, end.x),
                yMin: Math.min(start.y, end.y),
                yMax: Math.max(start.y, end.y),
              };
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        dragStartCellRef.current = null;
        dragPointerIdRef.current = null;
        zonePreviewRef.current = null;
        missionStore.addNoFlyZone(rect);
        scheduleRef.current();
      }
    };

    const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (dragPointerIdRef.current === e.pointerId) {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        dragStartCellRef.current = null;
        dragPointerIdRef.current = null;
        zonePreviewRef.current = null;
        scheduleRef.current();
      }
    };

    const handlePointerLeave = () => {
      if (dragStartCellRef.current) return;
      hoverCellRef.current = null;
      hoverHitRef.current = null;
      updateCursor('default');
      scheduleRef.current();
    };

    return (
      <div
        ref={containerRef}
        className={`relative w-full h-full overflow-hidden select-none bg-[#F6F5F0] ${className ?? ''}`}
      >
        <canvas
          ref={canvasRef}
          aria-label="KESTREL aeronautical airspace mission chart"
          className="block w-full h-full touch-none"
          style={{ cursor }}
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onPointerLeave={handlePointerLeave}
        />
      </div>
    );
  },
);
