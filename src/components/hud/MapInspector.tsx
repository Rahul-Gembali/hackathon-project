import * as Slider from '@radix-ui/react-slider';
import { useEffect, useState, type CSSProperties } from 'react';
import { Eye, EyeOff, Lock, Play, Plus, Trash2, X } from 'lucide-react';
import { findPracticeStop } from '../../data/practiceStops';
import { CELL_SIZE_M } from '../../config/constants';
import { formatClockMMSS, formatSignedDelta } from '../../state/diff';
import {
  getActiveDiff,
  getActivePlan,
  getCompletedTaskIdsAtTime,
  getDroneChargePct,
  missionStore,
  useMissionStore,
} from '../../state/missionStore';
import type { DroneId, TaskPriority, UnassignedTask } from '../../types/kestrel';
import { cn } from '../../lib/utils';
import { GlassSurface } from './GlassSurface';

const UNASSIGNED_LABELS: Record<UnassignedTask['reason'], string> = {
  no_matching_sensor: 'No matching sensor',
  blocked_by_closure: 'Blocked by closure',
  insufficient_battery_reserve: 'Insufficient 15% return reserve',
  unresolvable_conflict: 'Unresolvable conflict',
};

const DRONE_ROLES: Record<DroneId, string> = {
  K01: 'Medical response · First-aid cargo',
  K02: 'Rapid survey · Lightweight airframe',
  K03: 'Terrain mapping · LiDAR scanner',
  K04: 'Long-range relay · Twin antennas',
};

const PRIORITIES: TaskPriority[] = ['P1', 'P2', 'P3'];

export interface MapInspectorProps {
  anchor: { x: number; y: number } | null;
}

function useViewportSize() {
  const [size, setSize] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1024,
    h: typeof window !== 'undefined' ? window.innerHeight : 768,
  }));

  useEffect(() => {
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return size;
}

export function MapInspector({ anchor }: MapInspectorProps) {
  const selectedEntity = useMissionStore((s) => s.selectedEntity);
  const scenarioId = useMissionStore((s) => s.scenarioId);
  const drones = useMissionStore((s) => s.drones);
  const tasks = useMissionStore((s) => s.tasks);
  const noFlyZones = useMissionStore((s) => s.noFlyZones);
  const activePlan = useMissionStore((s) => getActivePlan(s));
  const diff = useMissionStore((s) => getActiveDiff(s));
  const showBeforeAfter = useMissionStore((s) => s.showBeforeAfter);
  const isDrawerOpen = useMissionStore((s) => s.isDrawerOpen);
  const currentTimeSec = useMissionStore((s) => s.playback.currentTimeSec);
  const isCompletedTask = useMissionStore((s) => {
    if (s.selectedEntity?.kind !== 'task') return false;
    const completed = getCompletedTaskIdsAtTime(getActivePlan(s), s.playback.currentTimeSec);
    return completed.has(s.selectedEntity.id);
  });

  const chargePct = useMissionStore((s) => {
    const selected = s.selectedEntity;
    const drone = selected?.kind === 'drone' && s.drones.find(item => item.id === selected.id);
    return drone ? Math.floor(getDroneChargePct(s, drone) + 1e-8) : 0;
  });
  const viewport = useViewportSize();
  const isDesktop = viewport.w >= 768;

  if (!selectedEntity) return null;

  // Compute safe desktop anchor position (flipping horizontally/vertically around entity)
  let wrapperClass =
    'fixed inset-x-0 bottom-[122px] z-30 flex justify-center px-2.5 md:inset-auto md:bottom-auto md:block md:px-0';
  let desktopStyle: CSSProperties | undefined;

  if (isDesktop && anchor) {
    const cardW = 280;
    const cardH = 260;
    const gap = 22;
    const marginTop = 58;
    const marginBottom = 86;
    const marginSide = 14;
    const rightLimit = isDrawerOpen ? viewport.w - 414 : viewport.w - marginSide;

    let left = anchor.x + gap;
    if (left + cardW > rightLimit) {
      left = anchor.x - cardW - gap;
    }
    left = Math.max(marginSide, Math.min(left, rightLimit - cardW));

    let top = anchor.y - 36;
    if (top + cardH > viewport.h - marginBottom) {
      top = viewport.h - cardH - marginBottom;
    }
    top = Math.max(marginTop, top);

    desktopStyle = { left, top, width: cardW };
  }

  const taskNameById = new Map(tasks.map((t) => [t.id, t.name]));

  const renderBody = () => {
    if (selectedEntity.kind === 'task') {
      const task = tasks.find((t) => t.id === selectedEntity.id);
      const practice = findPracticeStop(scenarioId, selectedEntity.id);
      if (!task && practice) {
        return (
          <div className="space-y-2.5">
            <div className="pr-6">
              <div className="font-mono text-[10px] font-semibold uppercase text-[#216352]">Practice stop</div>
              <h3 className="text-[15px] font-bold" style={{ fontFamily: 'var(--font-display)' }}>
                {practice.name}
              </h3>
            </div>
            <p className="text-[12px] leading-snug text-[#141517]/75">{practice.description}</p>
            <div className="font-mono text-[10px] uppercase text-[#141517]/65">
              {practice.priority} · {practice.requiredSensor} scan
            </div>
            <button
              type="button"
              onClick={() => missionStore.addPracticeStop(practice.id)}
              className="inline-flex min-h-[32px] w-full items-center justify-center gap-1.5 rounded-lg bg-[#141517] px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#29343A]"
            >
              <Plus aria-hidden="true" className="size-3.5" />
              Add to mission
            </button>
          </div>
        );
      }
      if (!task) return null;
      const row = diff.rows.find((r) => r.taskId === task.id);
      const unassigned = activePlan.unassigned.find((u) => u.taskId === task.id);
      const deltaLabel = row ? formatSignedDelta(row.deltaSec) : '';

      return (
        <div className="space-y-2.5">
          <div className="pr-6">
            <div className="font-mono text-[10px] font-medium text-[#141517]/55 uppercase">
              Site · {(task.coord.x * 0.1).toFixed(1)} km, {(task.coord.y * 0.1).toFixed(1)} km
            </div>
            <h3
              className="mt-0.5 text-[15px] font-bold leading-tight text-[#141517]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              {task.name}
            </h3>
            <span className="mt-1 inline-block rounded border border-[#DCD8CC] bg-[#FFFFFF]/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#141517]/80">
              {task.requiredSensor}
            </span>
          </div>

          {/* Priority segmented control */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[10.5px] font-semibold text-[#141517]/65 uppercase tracking-[0.04em]">
                Priority
              </span>
              {isCompletedTask && (
                <span className="inline-flex items-center gap-1 font-mono text-[9.5px] font-semibold text-[#00776B]">
                  <Lock className="size-2.5" />
                  Completed — locked
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-[#DCD8CC] bg-[#EAE8E0]/75 p-0.5">
              {PRIORITIES.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={isCompletedTask}
                  onClick={() => missionStore.setTaskPriority(task.id, p)}
                  className={cn(
                    'min-h-[28px] rounded font-mono text-[11px] font-semibold transition-colors',
                    task.priority === p
                      ? p === 'P1'
                        ? 'bg-[#F9662C] text-white'
                        : 'bg-[#141517] text-[#F6F5F0]'
                      : 'text-[#141517]/70 hover:text-[#141517]',
                    isCompletedTask && 'cursor-not-allowed opacity-60',
                  )}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          {/* Assignment / Handoff readout */}
          <div className="rounded-lg border border-[#DCD8CC] bg-[#FFFFFF]/80 px-2.5 py-2 text-[11px]">
            {unassigned ? (
              <div className="space-y-0.5">
                <div className="font-semibold text-[#D92D20]">Unassigned</div>
                <div className="font-mono text-[10px] text-[#D92D20]/90">
                  {UNASSIGNED_LABELS[unassigned.reason]}
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2 font-mono tabular-nums">
                <span className="text-[#141517]/65">
                  {row?.afterDroneId ?? '—'} arrival
                </span>
                <span className="font-semibold text-[#141517]">
                  {formatClockMMSS(row?.afterArrivalSec)}
                </span>
              </div>
            )}

            {showBeforeAfter && row && (row.beforeArrivalSec !== null || row.status === 'added') && (
              <div className="mt-1 flex items-center justify-between gap-2 border-t border-[#EAE8E0] pt-1 font-mono text-[10px] tabular-nums text-[#141517]/65">
                <span>
                  {row.beforeDroneId ? `${row.beforeDroneId} ` : ''}
                  {formatClockMMSS(row.beforeArrivalSec)} →{' '}
                  {row.afterDroneId ? `${row.afterDroneId} ` : ''}
                  {formatClockMMSS(row.afterArrivalSec)}
                </span>
                {deltaLabel && (
                  <span
                    className={cn(
                      'font-semibold',
                      row.deltaSec !== null && row.deltaSec < 0 ? 'text-[#00776B]' : 'text-[#C2410C]',
                    )}
                  >
                    {deltaLabel}
                  </span>
                )}
              </div>
            )}
          </div>

          {!isCompletedTask && (
            <button
              type="button"
              onClick={() => missionStore.removeTask(task.id)}
              className="inline-flex min-h-[28px] w-full items-center justify-center gap-1.5 rounded-lg border border-[#D92D20]/30 bg-[#FFFFFF]/80 px-2.5 py-1 text-[11px] font-semibold text-[#D92D20] transition-colors hover:bg-[#D92D20]/8"
            >
              <Trash2 className="size-3.5" />
              <span>Remove task</span>
            </button>
          )}
        </div>
      );
    }

    if (selectedEntity.kind === 'drone') {
      const drone = drones.find((d) => d.id === selectedEntity.id);
      const plan = drone ? activePlan.dronePlans[drone.id] : null;
      if (!drone || !plan) return null;

      return (
        <div className="space-y-2.5">
          <div className="pr-6">
            <div className="flex items-center gap-1.5">
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: drone.color }}
              />
              <span className="font-mono text-[11px] font-semibold text-[#141517]">
                {drone.id}
              </span>
              <span className="text-[12px] font-semibold text-[#141517]/75">
                {drone.label}
              </span>
            </div>
            <div className="mt-1 text-[10.5px] font-medium text-[#141517]/70">{DRONE_ROLES[drone.id]}</div>
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {drone.sensors.map((s) => (
                <span
                  key={s}
                  className="rounded border border-[#DCD8CC] bg-[#FFFFFF]/85 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase text-[#141517]/80"
                >
                  {s}
                </span>
              ))}
              <span className="ml-auto font-mono text-[9.5px] tabular-nums text-[#141517]/60">
                {drone.speedMs} m/s · {drone.burnWhPerKm} Wh/km
              </span>
            </div>
          </div>

          {/* Live Battery Slider */}
          <div className="rounded-lg border border-[#DCD8CC] bg-[#FFFFFF]/80 px-2.5 py-2">
            <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
              <span className="text-[#141517]/65">{currentTimeSec > 0 ? 'Charge at pause' : 'Starting battery'}</span>
              <span
                className={cn(
                  'font-semibold',
                  chargePct <= 32 ? 'text-[#D92D20]' : 'text-[#141517]',
                )}
              >
                {chargePct}%
              </span>
            </div>
            <Slider.Root
              value={[chargePct]}
              min={15}
              max={100}
              step={1}
              aria-label={`${drone.id} battery charge percent`}
              onValueChange={([v]) => {
                if (typeof v === 'number') missionStore.setDroneBattery(drone.id, v);
              }}
              className="relative mt-1.5 flex h-5 w-full touch-none select-none items-center"
            >
              <Slider.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-[#DCD8CC]">
                <Slider.Range
                  className="absolute h-full"
                  style={{
                    backgroundColor: chargePct <= 32 ? '#D92D20' : drone.color,
                  }}
                />
              </Slider.Track>
              <Slider.Thumb className="block size-4 rounded-full border-2 border-[#141517] bg-[#FFFFFF] shadow-sm focus:outline-none focus:ring-2 focus:ring-[#141517]/25" />
            </Slider.Root>
          </div>

          {/* Assigned sequence + telemetry */}
          <div className="space-y-1.5 rounded-lg border border-[#DCD8CC] bg-[#FFFFFF]/80 px-2.5 py-2 text-[10.5px]">
            <div className="font-mono text-[9.5px] font-semibold uppercase text-[#141517]/55">
              Route sequence
            </div>
            <div className="text-[11px] text-[#141517]">
              {plan.taskIds.length > 0
                ? plan.taskIds.map((tid) => taskNameById.get(tid) ?? tid).join(' → ')
                : 'Standby at depot'}
            </div>
            <div className="grid grid-cols-2 gap-x-2 gap-y-1 border-t border-[#EAE8E0] pt-1.5 font-mono text-[10px] tabular-nums">
              <div className="flex justify-between">
                <span className="text-[#141517]/55">Hold</span>
                <span>{Math.round(plan.holdSec)} s</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#141517]/55">Dist</span>
                <span>{(plan.distanceM / 1000).toFixed(2)} km</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#141517]/55">Used</span>
                <span>{plan.energyUsedWh.toFixed(1)} Wh</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#141517]/55">Ret %</span>
                <span className={plan.returnChargePct < 20 ? 'text-[#D92D20] font-semibold' : ''}>
                  {plan.returnChargePct.toFixed(0)}%
                </span>
              </div>
              <div className="col-span-2 flex justify-between border-t border-[#EAE8E0] pt-1">
                <span className="text-[#141517]/55">Return clock</span>
                <span className="font-semibold text-[#141517]">
                  {formatClockMMSS(plan.returnTimeSec)}
                </span>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (selectedEntity.kind === 'conflict') {
      const conflict = activePlan.conflicts.find((c) => c.id === selectedEntity.id);
      if (!conflict) return null;

      return (
        <div className="space-y-2.5">
          <div className="pr-6">
            <div className="font-mono text-[10px] font-medium text-[#141517]/55 uppercase">
              Conflict · {Math.round(conflict.timeSec)} s
            </div>
            <h3
              className="mt-0.5 text-[15px] font-bold text-[#141517]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              {conflict.droneA} / {conflict.droneB}
            </h3>
          </div>

          <div className="rounded-lg border border-[#DCD8CC] bg-[#FFFFFF]/80 px-2.5 py-2 font-mono text-[11px] tabular-nums">
            <div className="flex items-center justify-between">
              <span className="text-[#141517]/60">Separation</span>
              <span
                className={cn(
                  'font-semibold',
                  conflict.resolved ? 'text-[#00776B]' : 'text-[#D92D20]',
                )}
              >
                {conflict.initialSeparationM.toFixed(1)} m → {conflict.resolvedSeparationM.toFixed(1)} m
              </span>
            </div>
            {conflict.resolutionAction && (
              <p className="mt-1.5 font-sans text-[11px] leading-snug text-[#141517]/75">
                {conflict.resolutionAction}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={() => missionStore.scrubToConflict(conflict.id)}
            className="inline-flex min-h-[30px] w-full items-center justify-center gap-1.5 rounded-lg bg-[#141517] px-3 py-1 text-[11.5px] font-semibold text-[#F6F5F0] transition-colors hover:bg-[#2A2C30]"
          >
            <Play className="size-3.5 fill-current" />
            <span>
              Scrub to conflict ({Math.round(currentTimeSec)}s → {Math.round(conflict.timeSec)}s)
            </span>
          </button>
        </div>
      );
    }

    // No-Fly Zone
    const zone = noFlyZones.find((z) => z.id === selectedEntity.id);
    if (!zone) return null;
    const widthM = (zone.xMax - zone.xMin + 1) * CELL_SIZE_M;
    const heightM = (zone.yMax - zone.yMin + 1) * CELL_SIZE_M;

    return (
      <div className="space-y-2.5">
        <div className="pr-6">
          <div className="font-mono text-[10px] font-medium text-[#D92D20] uppercase">
            No-fly closure
          </div>
          <h3
            className="mt-0.5 text-[15px] font-bold text-[#141517]"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            {zone.label}
          </h3>
          <div className="mt-0.5 font-mono text-[10.5px] tabular-nums text-[#141517]/65">
            Footprint: {widthM} m × {heightM} m
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => missionStore.toggleNoFlyZone(zone.id)}
            className={cn(
              'inline-flex min-h-[30px] items-center justify-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors',
              zone.active
                ? 'border-[#141517] bg-[#141517] text-[#F6F5F0]'
                : 'border-[#DCD8CC] bg-[#FFFFFF] text-[#141517]',
            )}
          >
            {zone.active ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
            <span>{zone.active ? 'Active' : 'Bypass'}</span>
          </button>
          <button
            type="button"
            onClick={() => missionStore.removeNoFlyZone(zone.id)}
            className="inline-flex min-h-[30px] items-center justify-center gap-1.5 rounded-lg border border-[#D92D20]/30 bg-[#FFFFFF]/80 px-2 py-1 text-[11px] font-semibold text-[#D92D20] transition-colors hover:bg-[#D92D20]/8"
          >
            <Trash2 className="size-3.5" />
            <span>Remove</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className={wrapperClass} style={desktopStyle}>
      <GlassSurface
        role="dialog"
        aria-label="Map entity inspector"
        live
        tint={0.84}
        blur={4}
        className="w-[calc(100vw-20px)] rounded-2xl p-3 md:w-full"
      >
        <div className="kestrel-scroll relative max-h-[34dvh] overflow-y-auto overflow-x-hidden md:max-h-none md:overflow-visible">
          <button
            type="button"
            onClick={() => missionStore.selectEntity(null)}
            aria-label="Close inspector"
            className="absolute right-0 top-0 z-20 inline-flex size-6 items-center justify-center rounded-md border border-[#DCD8CC] bg-[#FFFFFF]/90 text-[#141517]/75 transition-colors hover:border-[#141517]/40 hover:text-[#141517]"
          >
            <X className="size-3.5" />
          </button>
          {renderBody()}
        </div>
      </GlassSurface>
    </div>
  );
}
