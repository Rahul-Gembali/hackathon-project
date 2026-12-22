import * as Slider from '@radix-ui/react-slider';
import {
  BatteryCharging,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import { formatClockMMSS } from '../../state/diff';
import {
  getActivePlan,
  getDroneChargePct,
  missionStore,
  useMissionStore,
} from '../../state/missionStore';
import type { SensorType, TaskPriority } from '../../types/kestrel';
import { cn } from '../../lib/utils';
import { GlassSurface } from './GlassSurface';

const PRIORITIES: TaskPriority[] = ['P1', 'P2', 'P3'];
const SENSORS: { value: SensorType; label: string }[] = [
  { value: 'thermal', label: 'Thermal' },
  { value: 'optical', label: 'Optical' },
  { value: 'lidar', label: 'LiDAR' },
  { value: 'relay', label: 'Relay' },
];
const SPEEDS = [1, 5, 10] as const;

export function CommandDock() {
  const activeTool = useMissionStore((s) => s.activeTool);
  const taskDraft = useMissionStore((s) => s.taskDraft);
  const drones = useMissionStore((s) => s.activeTool === 'battery'
    ? s.drones.map(drone => ({ ...drone, chargePct: Math.floor(getDroneChargePct(s, drone) + 1e-8) }))
    : []);
  const isDirty = useMissionStore((s) => s.isDirty);
  const hasReplanError = useMissionStore((s) => s.replanError !== null);
  const dirtyHints = useMissionStore((s) => s.dirtyHints);
  const playback = useMissionStore((s) => s.playback);
  const lastReturnSec = useMissionStore((s) => getActivePlan(s).metrics.lastReturnSec);

  const toggleTool = (tool: 'add_task' | 'block_zone' | 'battery') => {
    missionStore.setActiveTool(activeTool === tool ? 'inspect' : tool);
  };

  const cycleSpeed = () => {
    const idx = SPEEDS.indexOf(playback.speedMultiplier);
    missionStore.setPlaybackSpeed(SPEEDS[(idx + 1) % SPEEDS.length]);
  };

  const safeEnd = Math.max(1, lastReturnSec);
  const pendingTitle = dirtyHints.length > 0 ? dirtyHints.join('\n') : 'Re-solve fleet with current edits';
  const editsPending = isDirty && !hasReplanError;
  const playTitle = hasReplanError
    ? 'Resolve replan error or discard pending edits to resume playback'
    : editsPending ? 'Replan fleet or discard pending edits to resume playback' : undefined;

  return (
    <div className="flex w-full min-w-0 flex-col items-center gap-2">
      {/* Contextual inline popovers strictly while tool is active */}
      {activeTool === 'add_task' && (
        <div className="pointer-events-auto w-full max-w-[440px] rounded-xl border border-[#DCD8CC] bg-[#F6F5F0]/96 p-2.5 text-[#141517] shadow-[0_8px_24px_rgba(20,21,23,0.10)] backdrop-blur-md">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <span className="mr-1 font-mono text-[10px] font-semibold text-[#141517]/55 uppercase">
                Pri
              </span>
              {PRIORITIES.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => missionStore.setTaskDraft({ priority: p })}
                  className={cn(
                    'min-h-[26px] rounded px-2 font-mono text-[11px] font-semibold transition-colors',
                    taskDraft.priority === p
                      ? p === 'P1'
                        ? 'bg-[#F9662C] text-white'
                        : 'bg-[#141517] text-[#F6F5F0]'
                      : 'border border-[#DCD8CC] bg-[#FFFFFF] text-[#141517]/75 hover:border-[#141517]/40',
                  )}
                >
                  {p}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {SENSORS.map((sensor) => (
                <button
                  key={sensor.value}
                  type="button"
                  onClick={() => missionStore.setTaskDraft({ requiredSensor: sensor.value })}
                  className={cn(
                    'min-h-[26px] rounded px-2 text-[10.5px] font-semibold transition-colors',
                    taskDraft.requiredSensor === sensor.value
                      ? 'bg-[#141517] text-[#F6F5F0]'
                      : 'border border-[#DCD8CC] bg-[#FFFFFF] text-[#141517]/75 hover:border-[#141517]/40',
                  )}
                >
                  {sensor.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-2 flex items-center gap-2">
            <input
              type="text"
              value={taskDraft.name}
              onChange={(e) => missionStore.setTaskDraft({ name: e.target.value })}
              maxLength={28}
              placeholder="Optional site name (e.g. Clinic)"
              aria-label="New task site name"
              className="min-w-0 flex-1 rounded-md border border-[#DCD8CC] bg-[#FFFFFF] px-2.5 py-1 text-[11.5px] text-[#141517] placeholder:text-[#141517]/40 focus:border-[#141517] focus:outline-none"
            />
            <span className="shrink-0 font-mono text-[10px] text-[#141517]/55">
              Tap chart to place
            </span>
          </div>
        </div>
      )}

      {activeTool === 'block_zone' && (
        <div className="pointer-events-auto rounded-full border border-[#D92D20]/35 bg-[#F6F5F0]/95 px-3 py-1 font-mono text-[10.5px] font-medium text-[#141517] shadow-[0_4px_16px_rgba(20,21,23,0.08)] backdrop-blur-sm">
          Drag airspace to close, or tap for a 4×3 cell block
        </div>
      )}

      {activeTool === 'battery' && (
        <div id="fleet-charge-panel" className="pointer-events-auto w-full max-w-[420px] rounded-xl border border-[#DCD8CC] bg-[#F6F5F0]/96 p-3 text-[#141517] shadow-[0_8px_24px_rgba(20,21,23,0.10)] backdrop-blur-md">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-[10px] font-semibold tracking-[0.05em] text-[#141517]/60 uppercase">
              {playback.currentTimeSec > 0 ? 'Fleet charge at pause' : 'Starting fleet charge'} (15%–100%)
            </span>
            <span className="font-mono text-[10px] text-[#141517]/50">
              or tap a drone
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {drones.map((drone) => (
              <div key={drone.id} className="space-y-1">
                <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                  <span className="flex items-center gap-1.5 font-semibold text-[#141517]">
                    <span
                      className="size-2 rounded-full"
                      style={{ backgroundColor: drone.color }}
                    />
                    {drone.id}
                  </span>
                  <span
                    className={cn(
                      'font-semibold',
                      drone.chargePct <= 32 ? 'text-[#D92D20]' : 'text-[#141517]/80',
                    )}
                  >
                    {drone.chargePct}%
                  </span>
                </div>
                <Slider.Root
                  value={[drone.chargePct]}
                  min={15}
                  max={100}
                  step={1}
                  onValueChange={([v]) => {
                    if (typeof v === 'number') missionStore.setDroneBattery(drone.id, v);
                  }}
                  className="relative flex h-4 w-full touch-none select-none items-center"
                >
                  <Slider.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-[#DCD8CC]">
                    <Slider.Range
                      className="absolute h-full"
                      style={{
                        backgroundColor: drone.chargePct <= 32 ? '#D92D20' : drone.color,
                      }}
                    />
                  </Slider.Track>
                  <Slider.Thumb
                    aria-label={`${drone.id} battery charge percent`}
                    className="block size-3.5 rounded-full border-2 border-[#141517] bg-[#FFFFFF] shadow-sm focus:outline-none focus:ring-2 focus:ring-[#141517]/25"
                  />
                </Slider.Root>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Main @liquid-glass Command Dock */}
      <GlassSurface
        role="toolbar"
        aria-label="Mission command dock"
        live
        tint={0.72}
        blur={6}
        className="pointer-events-auto w-auto max-w-[calc(100vw-20px)] rounded-2xl px-2 py-2 md:px-2.5 md:py-1.5"
      >
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:gap-2.5">
          {/* Row 1 on mobile: Perturbation tools + Primary Replan button */}
          <div className="flex items-center justify-between gap-1.5 md:justify-start">
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-pressed={activeTool === 'add_task'}
                onClick={() => toggleTool('add_task')}
                className={cn(
                  'inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-1.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap md:px-2',
                  activeTool === 'add_task'
                    ? 'border-[#141517] bg-[#141517] text-[#F6F5F0]'
                    : 'border-[#DCD8CC]/90 bg-[#FFFFFF]/80 text-[#141517] hover:border-[#141517]/40',
                )}
              >
                <Plus className="size-3.5 shrink-0" />
                <span>Add task</span>
              </button>

              <button
                type="button"
                aria-pressed={activeTool === 'block_zone'}
                onClick={() => toggleTool('block_zone')}
                className={cn(
                  'inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-1.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap md:px-2',
                  activeTool === 'block_zone'
                    ? 'border-[#D92D20] bg-[#D92D20] text-white'
                    : 'border-[#DCD8CC]/90 bg-[#FFFFFF]/80 text-[#141517] hover:border-[#D92D20]/50',
                )}
              >
                <ShieldAlert className="size-3.5 shrink-0" />
                <span>Block zone</span>
              </button>

              <button
                type="button"
                aria-pressed={activeTool === 'battery'}
                onClick={() => toggleTool('battery')}
                className={cn(
                  'inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-1.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap md:px-2',
                  activeTool === 'battery'
                    ? 'border-[#141517] bg-[#141517] text-[#F6F5F0]'
                    : 'border-[#DCD8CC]/90 bg-[#FFFFFF]/80 text-[#141517] hover:border-[#141517]/40',
                )}
              >
                <BatteryCharging className="size-3.5 shrink-0" />
                <span>Battery</span>
              </button>
            </div>

            {/* Mobile Replan fleet button */}
            <div className="md:hidden">
              <button
                type="button"
                onClick={() => missionStore.replanFleet()}
                title={pendingTitle}
                className={cn(
                  'relative inline-flex min-h-[34px] items-center gap-1 whitespace-nowrap rounded-lg bg-[#F9662C] px-1.5 py-1 text-[11.5px] font-semibold text-white',
                  'shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_6px_18px_-4px_rgba(249,102,44,0.48)] transition-all active:scale-[0.96] hover:bg-[#E55820]',
                  isDirty && 'ring-2 ring-[#F9662C]/50 ring-offset-1 ring-offset-[#F6F5F0] animate-pulse motion-reduce:animate-none',
                )}
              >
                <RefreshCw className="size-3.5 shrink-0" />
                <span>Replan</span>
                {isDirty && dirtyHints.length > 0 && (
                  <span className="inline-flex min-w-[16px] items-center justify-center rounded-full bg-[#141517] px-1 font-mono text-[9.5px] leading-[16px] text-white tabular-nums">
                    {dirtyHints.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          <span aria-hidden="true" className="hidden h-5 w-px bg-[#DCD8CC] md:inline-block" />

          {/* Center: Playback controls */}
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => missionStore.setPlaying(!playback.isPlaying)}
              aria-label={playback.isPlaying ? 'Pause simulation' : 'Play simulation'}
              disabled={hasReplanError || editsPending}
              title={playTitle}
              className="inline-flex size-[32px] shrink-0 items-center justify-center rounded-lg border border-[#DCD8CC] bg-[#FFFFFF]/90 text-[#141517] transition-colors enabled:hover:border-[#141517]/45 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {playback.isPlaying ? (
                <Pause className="size-3.5 fill-current" />
              ) : (
                <Play className="size-3.5 translate-x-[0.5px] fill-current" />
              )}
            </button>

            <Slider.Root
              value={[Math.min(playback.currentTimeSec, safeEnd)]}
              min={0}
              max={safeEnd}
              step={1}
              onValueChange={([v]) => {
                if (typeof v === 'number') missionStore.scrubTo(v);
              }}
              className="relative flex h-6 w-full min-w-[110px] touch-none select-none items-center md:w-[150px]"
            >
              <Slider.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-[#DCD8CC]">
                <Slider.Range className="absolute h-full bg-[#141517]" />
              </Slider.Track>
              <Slider.Thumb
                aria-label="Mission timeline scrubber"
                className="block size-3.5 rounded-full border-2 border-[#141517] bg-[#FFFFFF] shadow-sm transition-transform hover:scale-110 focus:outline-none focus:ring-2 focus:ring-[#141517]/25"
              />
            </Slider.Root>

            <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-[#141517]/85">
              {formatClockMMSS(playback.currentTimeSec)}
              <span className="text-[#141517]/40"> / {formatClockMMSS(lastReturnSec)}</span>
            </span>

            <button
              type="button"
              onClick={cycleSpeed}
              aria-label={`Playback speed ${playback.speedMultiplier}x`}
              title="Cycle playback speed"
              className="inline-flex min-h-[28px] min-w-[34px] shrink-0 items-center justify-center rounded-md border border-[#DCD8CC] bg-[#FFFFFF]/85 px-1.5 font-mono text-[10.5px] font-semibold tabular-nums text-[#141517] transition-colors hover:border-[#141517]/45"
            >
              {playback.speedMultiplier}×
            </button>
          </div>

          <span aria-hidden="true" className="hidden h-5 w-px bg-[#DCD8CC] md:inline-block" />

          {/* Desktop Right: ONE solid primary action button */}
          <div className="hidden items-center gap-2 md:flex">
            <button
              type="button"
              onClick={() => missionStore.replanFleet()}
              title={pendingTitle}
              className={cn(
                'relative inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#F9662C] px-3.5 py-1.5 text-[12px] font-semibold text-white',
                'shadow-[inset_0_1px_0_rgba(255,255,255,0.36),0_6px_18px_-4px_rgba(249,102,44,0.48)] transition-all active:scale-[0.96] hover:bg-[#E55820]',
                isDirty &&
                  'ring-2 ring-[#F9662C]/55 ring-offset-1 ring-offset-[#F6F5F0] animate-pulse motion-reduce:animate-none',
              )}
            >
              <RefreshCw className="size-3.5 shrink-0" />
              <span>Replan fleet</span>
              {isDirty && dirtyHints.length > 0 && (
                <span className="ml-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-[#141517] px-1 font-mono text-[10px] leading-[18px] text-white tabular-nums">
                  {dirtyHints.length}
                </span>
              )}
            </button>
            {editsPending && (
              <button
                type="button"
                onClick={missionStore.discardPendingEdits}
                aria-label="Discard pending edits"
                title="Discard pending edits"
                className="hidden min-h-8 items-center gap-1 rounded-md px-1.5 text-[11px] font-semibold text-[#141517]/80 hover:bg-[#141517]/5 hover:text-[#141517] lg:inline-flex"
              >
                <RotateCcw aria-hidden="true" className="size-3.5" />
                Discard
              </button>
            )}
          </div>
        </div>
        {editsPending && (
          <div className="mt-1.5 flex justify-center">
            <div role="status" className="rounded-full border border-amber-600/35 bg-amber-50 px-2.5 py-1 font-mono text-[10px] font-semibold text-[#141517]">
              Prior plan · edits pending
            </div>
          </div>
        )}
      </GlassSurface>
    </div>
  );
}
