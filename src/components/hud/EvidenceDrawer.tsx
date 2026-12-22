import * as Dialog from '@radix-ui/react-dialog';
import * as Tabs from '@radix-ui/react-tabs';
import {
  AlertTriangle,
  CheckCircle2,
  Play,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import {
  formatClockMMSS,
  formatSignedDelta,
  type TaskHandoffRow,
} from '../../state/diff';
import {
  getActiveDiff,
  getActivePlan,
  missionStore,
  useMissionStore,
} from '../../state/missionStore';
import type { DroneId, UnassignedTask } from '../../types/kestrel';
import { cn } from '../../lib/utils';

const UNASSIGNED_LABELS: Record<UnassignedTask['reason'], string> = {
  no_matching_sensor: 'No matching sensor',
  blocked_by_closure: 'Blocked by closure',
  insufficient_battery_reserve: 'Insufficient 15% return reserve',
  unresolvable_conflict: 'Unresolvable conflict',
};

const STATUS_BADGE_STYLES: Record<TaskHandoffRow['status'], string> = {
  added: 'bg-[#F9662C]/15 text-[#C2410C] border-[#F9662C]/35',
  handoff: 'bg-[#141517] text-[#F6F5F0] border-[#141517]',
  shifted: 'bg-[#1D5BFF]/12 text-[#1D5BFF] border-[#1D5BFF]/25',
  dropped: 'bg-[#D92D20]/12 text-[#D92D20] border-[#D92D20]/30',
  recovered: 'bg-[#00776B]/12 text-[#00776B] border-[#00776B]/30',
  unchanged: 'bg-[#EAE8E0] text-[#141517]/65 border-[#DCD8CC]',
};

const DRONE_IDS: DroneId[] = ['K01', 'K02', 'K03', 'K04'];

export function EvidenceDrawer() {
  const isDrawerOpen = useMissionStore((s) => s.isDrawerOpen);
  const scenario = useMissionStore((s) => s.scenario);
  const activeMode = useMissionStore((s) => s.activeMode);
  const drones = useMissionStore((s) => s.drones);
  const tasks = useMissionStore((s) => s.tasks);
  const kestrelPlan = useMissionStore((s) => s.kestrelPlan);
  const greedyPlan = useMissionStore((s) => s.greedyPlan);
  const activePlan = useMissionStore((s) => getActivePlan(s));
  const diff = useMissionStore((s) => getActiveDiff(s));
  const selectedEntity = useMissionStore((s) => s.selectedEntity);

  const m = activePlan.metrics;
  const km = kestrelPlan.metrics;
  const gm = greedyPlan.metrics;
  const taskNameById = new Map(tasks.map((t) => [t.id, t.name]));

  const kestrelWinsScore = km.score > gm.score + 0.005;
  const greedyWinsScore = gm.score > km.score + 0.005;

  const closeOnMobile = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      missionStore.setDrawerOpen(false);
    }
  };

  return (
    <Dialog.Root
      open={isDrawerOpen}
      onOpenChange={(open) => missionStore.setDrawerOpen(open)}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[#141517]/20 backdrop-blur-[1px] transition-opacity md:bg-[#141517]/10" />
        <Dialog.Content
          aria-describedby={undefined}
          className={cn(
            'fixed z-50 flex flex-col bg-[#F6F5F0] text-[#141517] shadow-[0_16px_48px_rgba(20,21,23,0.16)] focus:outline-none',
            // Mobile bottom sheet
            'inset-x-0 bottom-0 max-h-[78dvh] rounded-t-2xl border-t border-[#DCD8CC]',
            // Desktop right drawer
            'md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-[400px] md:rounded-none md:border-l md:border-t-0',
          )}
        >
          {/* Mobile grab handle */}
          <div aria-hidden="true" className="mx-auto mt-2 h-1 w-10 rounded-full bg-[#DCD8CC] md:hidden" />

          {/* Header */}
          <div className="flex shrink-0 items-start justify-between gap-2 border-b border-[#DCD8CC] px-4 py-3">
            <div className="min-w-0">
              <div className="font-mono text-[10px] font-semibold tracking-[0.06em] text-[#141517]/55 uppercase">
                {scenario.code} · Evidence
              </div>
              <Dialog.Title
                className="truncate text-[17px] font-bold tracking-[-0.02em] text-[#141517]"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                {scenario.title}
              </Dialog.Title>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  missionStore.runScenarioProof();
                  closeOnMobile();
                }}
                className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[#F9662C]/35 bg-[#F9662C]/12 px-2 py-1 text-[11px] font-semibold text-[#C2410C] transition-colors hover:bg-[#F9662C]/20"
                title={scenario.quickDemoNote}
              >
                <Sparkles className="size-3 shrink-0" />
                <span>Run demo proof</span>
              </button>
              <button
                type="button"
                onClick={() => missionStore.resetScenario()}
                aria-label="Reset scenario"
                title="Reset scenario"
                className="inline-flex size-[30px] items-center justify-center rounded-md border border-[#DCD8CC] bg-[#FFFFFF] text-[#141517]/75 transition-colors hover:border-[#141517]/40 hover:text-[#141517]"
              >
                <RotateCcw className="size-3.5" />
              </button>
              <Dialog.Close
                aria-label="Close evidence drawer"
                className="inline-flex size-[30px] items-center justify-center rounded-md border border-[#DCD8CC] bg-[#FFFFFF] text-[#141517]/75 transition-colors hover:border-[#141517]/40 hover:text-[#141517]"
              >
                <X className="size-4" />
              </Dialog.Close>
            </div>
          </div>

          {/* Scrollable Body */}
          <div className="kestrel-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3">
            {/* Live Metric Strip */}
            <div className="grid grid-cols-3 gap-1.5">
              {[
                {
                  label: 'Coverage',
                  value: `${m.servedCount}/${m.totalTasks}`,
                  sub: `${Math.round(m.coverageRatio * 100)}%`,
                },
                {
                  label: 'Last return',
                  value: formatClockMMSS(m.lastReturnSec),
                  sub: 'MM:SS',
                },
                {
                  label: 'Energy',
                  value: `${m.energyUsedWh.toFixed(0)}`,
                  sub: `/ ${m.startingWh.toFixed(0)} Wh`,
                },
                {
                  label: 'Violations',
                  value: String(m.violationsCount),
                  sub: m.violationsCount === 0 ? 'clear' : 'breach',
                  alert: m.violationsCount > 0,
                },
                {
                  label: 'Score',
                  value: m.score.toFixed(2),
                  sub: activeMode,
                },
                {
                  label: 'Runtime',
                  value: `${m.runtimeMs.toFixed(1)}`,
                  sub: 'ms',
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className={cn(
                    'rounded-lg border px-2.5 py-2',
                    item.alert
                      ? 'border-[#D92D20]/35 bg-[#D92D20]/8'
                      : 'border-[#DCD8CC] bg-[#FFFFFF]/80',
                  )}
                >
                  <div className="text-[10px] font-medium text-[#141517]/55 uppercase tracking-[0.04em]">
                    {item.label}
                  </div>
                  <div
                    className={cn(
                      'mt-0.5 font-mono text-[14px] font-semibold leading-tight tabular-nums',
                      item.alert ? 'text-[#D92D20]' : 'text-[#141517]',
                    )}
                  >
                    {item.value}
                    <span className="ml-1 text-[10px] font-normal text-[#141517]/50">
                      {item.sub}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Planner Comparison Table (Kestrel vs Greedy) */}
            <section className="mt-3 overflow-hidden rounded-lg border border-[#DCD8CC] bg-[#FFFFFF]/85">
              <div className="border-b border-[#DCD8CC] bg-[#EAE8E0]/55 px-2.5 py-1.5 text-[10px] font-semibold tracking-[0.05em] text-[#141517]/65 uppercase">
                Identical snapshot comparison
              </div>
              <table className="w-full border-collapse text-[11px] font-mono tabular-nums">
                <thead>
                  <tr className="border-b border-[#DCD8CC]/70 text-[10px] text-[#141517]/55">
                    <th className="py-1.5 pl-2.5 pr-1 text-left font-sans font-semibold">Metric</th>
                    <th
                      className={cn(
                        'px-2 py-1.5 text-right font-semibold',
                        activeMode === 'kestrel' && 'bg-[#141517]/6 text-[#141517]',
                      )}
                    >
                      Kestrel
                    </th>
                    <th
                      className={cn(
                        'py-1.5 pl-2 pr-2.5 text-right font-semibold',
                        activeMode === 'greedy' && 'bg-[#141517]/6 text-[#141517]',
                      )}
                    >
                      Greedy
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE8E0]">
                  <tr>
                    <td className="py-1.5 pl-2.5 pr-1 font-sans text-[#141517]/75">Score</td>
                    <td
                      className={cn(
                        'px-2 py-1.5 text-right',
                        activeMode === 'kestrel' && 'bg-[#141517]/5',
                        kestrelWinsScore ? 'font-bold text-[#00776B]' : 'text-[#141517]',
                      )}
                    >
                      {km.score.toFixed(2)}
                    </td>
                    <td
                      className={cn(
                        'py-1.5 pl-2 pr-2.5 text-right',
                        activeMode === 'greedy' && 'bg-[#141517]/5',
                        greedyWinsScore ? 'font-bold text-[#00776B]' : 'text-[#141517]',
                      )}
                    >
                      {gm.score.toFixed(2)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pl-2.5 pr-1 font-sans text-[#141517]/75">Coverage</td>
                    <td className={cn('px-2 py-1.5 text-right', activeMode === 'kestrel' && 'bg-[#141517]/5')}>
                      {km.servedCount}/{km.totalTasks}
                    </td>
                    <td className={cn('py-1.5 pl-2 pr-2.5 text-right', activeMode === 'greedy' && 'bg-[#141517]/5')}>
                      {gm.servedCount}/{gm.totalTasks}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pl-2.5 pr-1 font-sans text-[#141517]/75">Last return</td>
                    <td className={cn('px-2 py-1.5 text-right', activeMode === 'kestrel' && 'bg-[#141517]/5')}>
                      {formatClockMMSS(km.lastReturnSec)}
                    </td>
                    <td className={cn('py-1.5 pl-2 pr-2.5 text-right', activeMode === 'greedy' && 'bg-[#141517]/5')}>
                      {formatClockMMSS(gm.lastReturnSec)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pl-2.5 pr-1 font-sans text-[#141517]/75">Energy (Wh)</td>
                    <td className={cn('px-2 py-1.5 text-right', activeMode === 'kestrel' && 'bg-[#141517]/5')}>
                      {km.energyUsedWh.toFixed(1)}
                    </td>
                    <td className={cn('py-1.5 pl-2 pr-2.5 text-right', activeMode === 'greedy' && 'bg-[#141517]/5')}>
                      {gm.energyUsedWh.toFixed(1)}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pl-2.5 pr-1 font-sans text-[#141517]/75">Violations</td>
                    <td
                      className={cn(
                        'px-2 py-1.5 text-right',
                        activeMode === 'kestrel' && 'bg-[#141517]/5',
                        km.violationsCount > 0 ? 'text-[#D92D20] font-semibold' : 'text-[#00776B]',
                      )}
                    >
                      {km.violationsCount}
                    </td>
                    <td
                      className={cn(
                        'py-1.5 pl-2 pr-2.5 text-right',
                        activeMode === 'greedy' && 'bg-[#141517]/5',
                        gm.violationsCount > 0 ? 'text-[#D92D20] font-semibold' : 'text-[#00776B]',
                      )}
                    >
                      {gm.violationsCount}
                    </td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pl-2.5 pr-1 font-sans text-[#141517]/75">Runtime (ms)</td>
                    <td className={cn('px-2 py-1.5 text-right', activeMode === 'kestrel' && 'bg-[#141517]/5')}>
                      {km.runtimeMs.toFixed(1)}
                    </td>
                    <td className={cn('py-1.5 pl-2 pr-2.5 text-right', activeMode === 'greedy' && 'bg-[#141517]/5')}>
                      {gm.runtimeMs.toFixed(1)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </section>

            {/* 3 Tabs */}
            <Tabs.Root defaultValue="assignments" className="mt-3">
              <Tabs.List
                aria-label="Evidence tabs"
                className="grid w-full grid-cols-3 rounded-lg border border-[#DCD8CC] bg-[#EAE8E0]/75 p-0.5"
              >
                <Tabs.Trigger
                  value="assignments"
                  className="rounded-md py-1.5 text-[11.5px] font-semibold text-[#141517]/65 transition-colors data-[state=active]:bg-[#FFFFFF] data-[state=active]:text-[#141517] data-[state=active]:shadow-[0_1px_2px_rgba(20,21,23,0.08)]"
                >
                  Assignments
                </Tabs.Trigger>
                <Tabs.Trigger
                  value="conflicts"
                  className="inline-flex items-center justify-center gap-1 rounded-md py-1.5 text-[11.5px] font-semibold text-[#141517]/65 transition-colors data-[state=active]:bg-[#FFFFFF] data-[state=active]:text-[#141517] data-[state=active]:shadow-[0_1px_2px_rgba(20,21,23,0.08)]"
                >
                  <span>Conflicts</span>
                  <span className="font-mono text-[10px] opacity-70 tabular-nums">
                    {activePlan.conflicts.length}
                  </span>
                </Tabs.Trigger>
                <Tabs.Trigger
                  value="rules"
                  className="rounded-md py-1.5 text-[11.5px] font-semibold text-[#141517]/65 transition-colors data-[state=active]:bg-[#FFFFFF] data-[state=active]:text-[#141517] data-[state=active]:shadow-[0_1px_2px_rgba(20,21,23,0.08)]"
                >
                  Rules
                </Tabs.Trigger>
              </Tabs.List>

              {/* Tab 1: Assignments */}
              <Tabs.Content value="assignments" className="mt-3 space-y-3 focus:outline-none">
                {/* Handoff table */}
                <div className="overflow-hidden rounded-lg border border-[#DCD8CC] bg-[#FFFFFF]/90">
                  <div className="border-b border-[#DCD8CC] bg-[#EAE8E0]/55 px-2.5 py-1.5 text-[10px] font-semibold tracking-[0.05em] text-[#141517]/65 uppercase">
                    Site handoffs ({diff.handoffCount} handed off)
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-[11px]">
                      <thead>
                        <tr className="border-b border-[#DCD8CC]/70 text-[10px] text-[#141517]/55">
                          <th className="py-1.5 pl-2.5 pr-1 text-left font-semibold">Site</th>
                          <th className="px-1 py-1.5 text-left font-semibold">Pri / Sensor</th>
                          <th className="px-1 py-1.5 text-right font-mono font-semibold">Before</th>
                          <th className="px-1 py-1.5 text-right font-mono font-semibold">After</th>
                          <th className="py-1.5 pl-1 pr-2.5 text-right font-mono font-semibold">Delta</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAE8E0]">
                        {diff.rows.map((row) => {
                          const isSelected =
                            selectedEntity?.kind === 'task' && selectedEntity.id === row.taskId;
                          const deltaText = formatSignedDelta(row.deltaSec);
                          return (
                            <tr
                              key={row.taskId}
                              onClick={() => {
                                missionStore.selectEntity({ kind: 'task', id: row.taskId });
                                closeOnMobile();
                              }}
                              className={cn(
                                'cursor-pointer transition-colors hover:bg-[#F6F5F0]',
                                isSelected && 'bg-[#F9662C]/8',
                              )}
                            >
                              <td className="py-1.5 pl-2.5 pr-1">
                                <div className="font-semibold text-[#141517] leading-tight">
                                  {row.name}
                                </div>
                                <span
                                  className={cn(
                                    'mt-0.5 inline-block rounded border px-1 py-0 font-mono text-[8.5px] font-semibold uppercase',
                                    STATUS_BADGE_STYLES[row.status],
                                  )}
                                >
                                  {row.status}
                                </span>
                              </td>
                              <td className="px-1 py-1.5 font-mono text-[10px] text-[#141517]/70 whitespace-nowrap">
                                <span className="font-semibold text-[#141517]">{row.priority}</span>{' '}
                                {row.requiredSensor}
                              </td>
                              <td className="px-1 py-1.5 text-right font-mono text-[10px] tabular-nums text-[#141517]/65 whitespace-nowrap">
                                {row.beforeDroneId ? `${row.beforeDroneId} ` : ''}
                                {formatClockMMSS(row.beforeArrivalSec)}
                              </td>
                              <td className="px-1 py-1.5 text-right font-mono text-[10px] tabular-nums text-[#141517] whitespace-nowrap">
                                {row.afterDroneId ? `${row.afterDroneId} ` : ''}
                                {formatClockMMSS(row.afterArrivalSec)}
                              </td>
                              <td
                                className={cn(
                                  'py-1.5 pl-1 pr-2.5 text-right font-mono text-[10px] tabular-nums whitespace-nowrap',
                                  row.deltaSec !== null && row.deltaSec < 0
                                    ? 'text-[#00776B]'
                                    : row.deltaSec !== null && row.deltaSec > 0
                                      ? 'text-[#C2410C]'
                                      : 'text-[#141517]/40',
                                )}
                              >
                                {deltaText || '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Per-drone assignment summary */}
                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold tracking-[0.05em] text-[#141517]/60 uppercase">
                    Fleet assignments
                  </div>
                  {DRONE_IDS.map((id) => {
                    const spec = drones.find((d) => d.id === id);
                    const plan = activePlan.dronePlans[id];
                    if (!spec || !plan) return null;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          missionStore.selectEntity({ kind: 'drone', id });
                          closeOnMobile();
                        }}
                        className="w-full rounded-lg border border-[#DCD8CC] bg-[#FFFFFF]/85 px-2.5 py-2 text-left transition-colors hover:border-[#141517]/35"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="size-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: spec.color }}
                            />
                            <span className="font-mono text-[11px] font-semibold text-[#141517]">
                              {id}
                            </span>
                            <span className="text-[11px] text-[#141517]/60">{spec.label}</span>
                          </div>
                          <span className="font-mono text-[10px] tabular-nums text-[#141517]/75">
                            ret {formatClockMMSS(plan.returnTimeSec)}
                          </span>
                        </div>
                        <div className="mt-1 text-[10.5px] text-[#141517]/80">
                          {plan.taskIds.length > 0
                            ? plan.taskIds.map((tid) => taskNameById.get(tid) ?? tid).join(' → ')
                            : 'Standby at depot'}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] tabular-nums text-[#141517]/55">
                          <span>hold {Math.round(plan.holdSec)}s</span>
                          <span>{plan.energyUsedWh.toFixed(1)} Wh</span>
                          <span>ret {plan.returnChargePct.toFixed(0)}%</span>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Missed sites & reasons */}
                <div className="rounded-lg border border-[#DCD8CC] bg-[#FFFFFF]/85 p-2.5">
                  <div className="text-[10px] font-semibold tracking-[0.05em] text-[#141517]/60 uppercase">
                    Missed sites &amp; reasons
                  </div>
                  {activePlan.unassigned.length === 0 ? (
                    <div className="mt-1.5 flex items-center gap-1.5 text-[11.5px] text-[#00776B]">
                      <CheckCircle2 className="size-3.5 shrink-0" />
                      <span>All sites assigned</span>
                    </div>
                  ) : (
                    <ul className="mt-1.5 space-y-1.5">
                      {activePlan.unassigned.map((item) => (
                        <li
                          key={item.taskId}
                          className="flex items-start justify-between gap-2 rounded border border-[#D92D20]/25 bg-[#D92D20]/6 px-2 py-1.5 text-[11px]"
                        >
                          <div className="flex items-center gap-1.5 font-semibold text-[#141517]">
                            <AlertTriangle className="size-3.5 shrink-0 text-[#D92D20]" />
                            <span>{taskNameById.get(item.taskId) ?? item.taskId}</span>
                          </div>
                          <span className="text-right font-mono text-[10px] text-[#D92D20]">
                            {UNASSIGNED_LABELS[item.reason]}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </Tabs.Content>

              {/* Tab 2: Conflicts */}
              <Tabs.Content value="conflicts" className="mt-3 space-y-2 focus:outline-none">
                {activePlan.conflicts.length === 0 ? (
                  <div className="rounded-lg border border-[#DCD8CC] bg-[#FFFFFF]/85 p-3 text-[11.5px] text-[#00776B]">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <CheckCircle2 className="size-4 shrink-0" />
                      <span>No separation conflicts detected</span>
                    </div>
                    <p className="mt-1 text-[11px] text-[#141517]/65">
                      All active flight corridors maintain at least 100 m simultaneous separation.
                    </p>
                  </div>
                ) : (
                  activePlan.conflicts.map((conflict) => (
                    <div
                      key={conflict.id}
                      className={cn(
                        'rounded-lg border p-2.5',
                        conflict.resolved
                          ? 'border-[#DCD8CC] bg-[#FFFFFF]/90'
                          : 'border-[#D92D20]/35 bg-[#D92D20]/6',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11.5px] font-semibold text-[#141517]">
                            {conflict.droneA} / {conflict.droneB}
                          </span>
                          <span className="font-mono text-[10px] tabular-nums text-[#141517]/60">
                            {Math.round(conflict.timeSec)} s
                          </span>
                        </div>
                        <span
                          className={cn(
                            'rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase',
                            conflict.resolved
                              ? 'border-[#00776B]/30 bg-[#00776B]/10 text-[#00776B]'
                              : 'border-[#D92D20]/35 bg-[#D92D20]/12 text-[#D92D20]',
                          )}
                        >
                          {conflict.resolved ? 'Resolved' : 'Unresolved'}
                        </span>
                      </div>
                      <div className="mt-1 font-mono text-[10.5px] tabular-nums text-[#141517]/80">
                        {conflict.initialSeparationM.toFixed(1)} m →{' '}
                        <span className="font-semibold text-[#141517]">
                          {conflict.resolvedSeparationM.toFixed(1)} m
                        </span>
                      </div>
                      {conflict.resolutionAction && (
                        <p className="mt-1 text-[11px] text-[#141517]/70">
                          {conflict.resolutionAction}
                        </p>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          missionStore.scrubToConflict(conflict.id);
                          closeOnMobile();
                        }}
                        className="mt-2 inline-flex min-h-[28px] items-center gap-1 rounded-md border border-[#141517] bg-[#141517] px-2.5 py-1 text-[11px] font-semibold text-[#F6F5F0] transition-colors hover:bg-[#2A2C30]"
                      >
                        <Play className="size-3 fill-current" />
                        <span>Scrub</span>
                      </button>
                    </div>
                  ))
                )}
              </Tabs.Content>

              {/* Tab 3: Rules */}
              <Tabs.Content value="rules" className="mt-3 space-y-3 focus:outline-none">
                <div className="rounded-lg border border-[#DCD8CC] bg-[#EAE8E0]/65 p-3 font-mono text-[11px] leading-relaxed text-[#141517]">
                  Score = 45C + 30R + 20 max(0, 1 - T/1200) + 5(1 - E/B)
                </div>

                <dl className="space-y-1.5 rounded-lg border border-[#DCD8CC] bg-[#FFFFFF]/85 p-3 text-[11px] text-[#141517]/80">
                  <div className="flex gap-2">
                    <dt className="w-5 shrink-0 font-mono font-semibold text-[#141517]">C</dt>
                    <dd>Fraction of sites served (`servedCount / totalTasks`).</dd>
                  </div>
                  <div className="flex gap-2">
                    <dt className="w-5 shrink-0 font-mono font-semibold text-[#141517]">R</dt>
                    <dd>
                      Weighted average of max(0, 1 − arrival / 1200 s) across all sites, weighted{' '}
                      <span className="font-mono font-semibold">P1=5, P2=3, P3=1</span>. Missed
                      sites earn zero.
                    </dd>
                  </div>
                  <div className="flex gap-2">
                    <dt className="w-5 shrink-0 font-mono font-semibold text-[#141517]">T</dt>
                    <dd>Seconds to the last drone return (makespan).</dd>
                  </div>
                  <div className="flex gap-2">
                    <dt className="w-5 shrink-0 font-mono font-semibold text-[#141517]">E / B</dt>
                    <dd>Total energy used (Wh) divided by starting fleet energy (Wh).</dd>
                  </div>
                </dl>

                <ul className="space-y-1.5 rounded-lg border border-[#DCD8CC] bg-[#FFFFFF]/85 p-3 text-[11px] leading-snug text-[#141517]/80">
                  <li>
                    <strong className="text-[#141517]">Pathfinding:</strong> 4-way A* on{' '}
                    <span className="font-mono">100 m</span> grid cells around active no-fly
                    closures.
                  </li>
                  <li>
                    <strong className="text-[#141517]">Kestrel vs Greedy:</strong> Kestrel inserts
                    in P1 → P3 order at the best feasible position then moves one task at a time to
                    improve score. Greedy appends the nearest feasible task.
                  </li>
                  <li>
                    <strong className="text-[#141517]">Separation:</strong>{' '}
                    <span className="font-mono">100 m</span> simultaneous separation enforced with
                    pre-leg hold deconfliction.
                  </li>
                  <li>
                    <strong className="text-[#141517]">Energy &amp; dwell:</strong>{' '}
                    <span className="font-mono">15%</span> return charge reserve and{' '}
                    <span className="font-mono">30 s</span> scan dwell per site.
                  </li>
                  <li>
                    Battery model tracks starting charge (%), distance/scan energy burn (Wh), and
                    a 15% hard return reserve. Battery aging, temperature derating, and
                    state-of-health (SOH) are not modeled. A mid-mission edit sets the charge at the pause time.
                  </li>
                </ul>
              </Tabs.Content>
            </Tabs.Root>
          </div>

          {/* Fixed Footer */}
          <div className="shrink-0 border-t border-[#DCD8CC] bg-[#EAE8E0]/55 px-4 py-2 font-mono text-[10px] text-[#141517]/60">
            Simulation assumptions only. Compute every result from live inputs.
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
