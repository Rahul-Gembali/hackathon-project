import { FileText, RotateCcw, Zap } from 'lucide-react';
import { SCENARIOS } from '../../data/scenarios';
import {
  getActivePlan,
  getPriorPlanForActiveMode,
  missionStore,
  useMissionStore,
} from '../../state/missionStore';
import { cn } from '../../lib/utils';

const mark = 'M2 10.5L22 3L14.5 21L11.5 13L2 10.5Z';
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="${mark}" fill="#F9662C"/></svg>`;

const PRESET_SHORT_LABELS: Record<(typeof SCENARIOS)[number]['id'], string> = {
  highwater: '01 Highwater',
  dambreach: '02 Dam breach',
  squall: '03 Squall line',
};

const PROOF_CHIP_LABELS: Record<(typeof SCENARIOS)[number]['id'], string> = {
  highwater: 'Trigger: Clinic call',
  dambreach: 'Inspect: 100s conflict',
  squall: 'Trigger: Drain K02 to 32%',
};

export function TopStrip() {
  const scenarioId = useMissionStore((s) => s.scenarioId);
  const activeMode = useMissionStore((s) => s.activeMode);
  const showBeforeAfter = useMissionStore((s) => s.showBeforeAfter);
  const isDirty = useMissionStore((s) => s.isDirty);
  const isDrawerOpen = useMissionStore((s) => s.isDrawerOpen);
  const hasPriorPlan = useMissionStore((s) => getPriorPlanForActiveMode(s) !== null);
  const runtimeMs = useMissionStore((s) => getActivePlan(s).metrics.runtimeMs);
  const violationsCount = useMissionStore((s) => getActivePlan(s).metrics.violationsCount);
  const unassignedCount = useMissionStore((s) => getActivePlan(s).unassigned.length);

  const hasAlertDot = isDirty || unassignedCount > 0;
  const hasViolations = violationsCount > 0;
  const showReset = showBeforeAfter || isDirty;

  return (
    <>
    <link rel="icon" href={`data:image/svg+xml,${encodeURIComponent(icon)}`} />
    <header
      className={cn(
        'fixed inset-x-0 top-0 z-20 border-b border-[#DCD8CC] bg-[#F6F5F0]/92 backdrop-blur-md',
        'px-2.5 py-1.5 md:px-4 md:py-0 md:h-[46px]',
      )}
    >
      <div className="mx-auto flex h-full max-w-[1600px] flex-col gap-1.5 md:flex-row md:flex-nowrap md:items-center md:justify-between md:gap-3">
        {/* Row 1 on mobile (Left on desktop): Brand mark + Scenario presets + mobile Evidence button */}
        <div className="flex min-w-0 items-center justify-between gap-2 md:justify-start md:gap-3">
          <div className="flex min-w-0 items-center gap-2 md:gap-3">
            <div className="flex shrink-0 items-center gap-1.5">
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="size-4.5 shrink-0 md:size-5"
                fill="none"
              >
                <path
                  d={mark}
                  fill="#F9662C"
                />
                <path
                  d="M22 3L11.5 13L14.5 21L22 3Z"
                  fill="#141517"
                  fillOpacity="0.18"
                />
              </svg>
              <span
                className="text-[14px] font-bold tracking-[-0.03em] text-[#141517] md:text-[15px]"
                style={{ fontFamily: 'var(--font-display)' }}
              >
                KESTREL
              </span>
            </div>

            <span aria-hidden="true" className="hidden h-4 w-px bg-[#DCD8CC] sm:inline-block" />

            {/* Scenario presets */}
            <nav
              aria-label="Scenario presets"
              className="flex min-w-0 items-center gap-0.5 rounded-md border border-[#DCD8CC] bg-[#EAE8E0]/75 p-0.5"
            >
              {SCENARIOS.map((preset) => {
                const active = preset.id === scenarioId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => missionStore.selectScenario(preset.id)}
                    aria-pressed={active}
                    className={cn(
                      'min-h-[28px] md:min-h-[26px] whitespace-nowrap rounded-[5px] px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors md:px-2 md:text-[11px]',
                      active
                        ? 'bg-[#FFFFFF] text-[#141517] shadow-[0_1px_2px_rgba(20,21,23,0.08)]'
                        : 'text-[#141517]/65 hover:text-[#141517]',
                    )}
                  >
                    <span className="sm:hidden">{preset.code.slice(0, 2)}</span>
                    <span className="hidden sm:inline">{PRESET_SHORT_LABELS[preset.id]}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Mobile-only Evidence button tucked neatly on Row 1 right */}
          <button
            type="button"
            onClick={() => missionStore.setDrawerOpen(!isDrawerOpen)}
            aria-expanded={isDrawerOpen}
            className={cn(
              'relative inline-flex min-h-[30px] items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-colors md:hidden',
              isDrawerOpen
                ? 'border-[#141517] bg-[#141517] text-[#F6F5F0]'
                : 'border-[#DCD8CC] bg-[#FFFFFF] text-[#141517] hover:border-[#141517]/45',
            )}
          >
            <FileText className="size-3.5 shrink-0" />
            <span>Evidence</span>
            {hasAlertDot && (
              <span
                aria-label={isDirty ? 'Unapplied edits pending' : 'Unassigned sites present'}
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  unassignedCount > 0 ? 'bg-[#D92D20]' : 'bg-[#F9662C]',
                )}
              />
            )}
          </button>
        </div>

        {/* Row 2 on mobile (Right on desktop): Runtime + Violations + Mode Toggle + Before/After + desktop Evidence */}
        <div className="flex min-w-0 items-center justify-between gap-1.5 md:justify-end md:gap-2">
          {/* Live telemetry */}
          <div className="flex items-center gap-1 font-mono text-[10px] tabular-nums md:gap-2 md:text-[11px]">
            <span
              className="rounded px-0.5 py-0.5 text-[#141517]/75 whitespace-nowrap md:px-1"
              title="Measured solver runtime"
            >
              {runtimeMs.toFixed(1)} ms
            </span>
            <span
              className={cn(
                'inline-flex items-center rounded border px-1.5 py-0.5 font-medium whitespace-nowrap',
                hasViolations
                  ? 'border-[#D92D20]/30 bg-[#D92D20]/10 text-[#D92D20]'
                  : 'border-[#00776B]/25 bg-[#00776B]/8 text-[#00776B]',
              )}
              title="Simultaneous separation violations (< 100 m)"
            >
              {violationsCount} {violationsCount === 1 ? 'violation' : 'violations'}
            </span>
          </div>

          <div className="flex items-center gap-1.5 md:gap-2">
            {/* Kestrel / Greedy segmented toggle */}
            <div
              role="group"
              aria-label="Planner mode"
              className="flex items-center rounded-md border border-[#DCD8CC] bg-[#EAE8E0]/75 p-0.5"
            >
              {(['kestrel', 'greedy'] as const).map((mode) => {
                const active = activeMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => missionStore.setPlannerMode(mode)}
                    aria-pressed={active}
                    className={cn(
                      'min-h-[28px] md:min-h-[26px] rounded-[5px] px-2 py-0.5 text-[10.5px] font-semibold capitalize transition-colors md:text-[11px]',
                      active
                        ? 'bg-[#141517] text-[#F6F5F0]'
                        : 'text-[#141517]/70 hover:text-[#141517]',
                    )}
                  >
                    {mode}
                  </button>
                );
              })}
            </div>

            {/* Before / After toggle */}
            <button
              type="button"
              disabled={!hasPriorPlan}
              aria-pressed={showBeforeAfter && hasPriorPlan}
              onClick={() => missionStore.setShowBeforeAfter(!showBeforeAfter)}
              title={
                hasPriorPlan
                  ? 'Toggle prior route ghost corridors and handoff delta pills'
                  : 'Replan the fleet to compare Before / After'
              }
              className={cn(
                'min-h-[28px] whitespace-nowrap rounded-md border px-2 py-0.5 text-[10.5px] font-semibold transition-colors md:text-[11px]',
                !hasPriorPlan && 'cursor-not-allowed border-[#DCD8CC] bg-transparent text-[#141517]/35',
                hasPriorPlan &&
                  (showBeforeAfter
                    ? 'border-[#141517] bg-[#141517] text-[#F6F5F0]'
                    : 'border-[#DCD8CC] bg-[#FFFFFF]/80 text-[#141517] hover:border-[#141517]/40'),
              )}
            >
              <span className="sm:hidden">B/A</span>
              <span className="hidden sm:inline">Before / After</span>
            </button>

            {/* Desktop Evidence drawer button */}
            <button
              type="button"
              onClick={() => missionStore.setDrawerOpen(!isDrawerOpen)}
              aria-expanded={isDrawerOpen}
              className={cn(
                'relative hidden min-h-[28px] items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-0.5 text-[11px] font-semibold transition-colors md:inline-flex',
                isDrawerOpen
                  ? 'border-[#141517] bg-[#141517] text-[#F6F5F0]'
                  : 'border-[#DCD8CC] bg-[#FFFFFF] text-[#141517] hover:border-[#141517]/45',
              )}
            >
              <FileText className="size-3.5 shrink-0" />
              <span>Evidence</span>
              {hasAlertDot && (
                <span
                  aria-label={isDirty ? 'Unapplied edits pending' : 'Unassigned sites present'}
                  className={cn(
                    'size-1.5 shrink-0 rounded-full',
                    unassignedCount > 0 ? 'bg-[#D92D20]' : 'bg-[#F9662C]',
                  )}
                />
              )}
            </button>
          </div>
        </div>
      </div>
    </header>

    {/* 1-Click Judge Proof Pill floating quietly at top-left below TopStrip */}
    <div className="fixed left-2.5 top-[92px] z-10 flex items-center gap-1.5 md:left-4 md:top-[54px]">
      <button
        type="button"
        onClick={() => missionStore.runScenarioProof()}
        className={cn(
          'inline-flex min-h-[28px] items-center gap-1.5 rounded-full border border-[#DCD8CC] bg-[#F6F5F0]/92 px-2.5 py-1',
          'text-[11px] font-semibold text-[#141517] shadow-[0_4px_14px_-2px_rgba(20,21,23,0.10)] backdrop-blur-md',
          'transition-all hover:border-[#F9662C]/60 hover:bg-[#FFFFFF] active:scale-[0.98]',
        )}
      >
        <Zap className="size-3 shrink-0 fill-[#F9662C] text-[#F9662C]" />
        <span>{PROOF_CHIP_LABELS[scenarioId]}</span>
      </button>
      {showReset && (
        <button
          type="button"
          onClick={() => missionStore.resetScenario()}
          aria-label="Reset scenario"
          title="Reset scenario"
          className={cn(
            'inline-flex size-[28px] items-center justify-center rounded-full border border-[#DCD8CC] bg-[#F6F5F0]/92 text-[#141517]/75',
            'shadow-[0_4px_14px_-2px_rgba(20,21,23,0.10)] backdrop-blur-md transition-all',
            'hover:border-[#141517]/40 hover:bg-[#FFFFFF] hover:text-[#141517] active:scale-[0.96]',
          )}
        >
          <RotateCcw className="size-3" />
        </button>
      )}
    </div>
    </>
  );
}
