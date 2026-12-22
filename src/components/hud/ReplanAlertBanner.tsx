import { TriangleAlert } from 'lucide-react';
import { missionStore, useMissionStore } from '../../state/missionStore';

export function ReplanAlertBanner() {
  const error = useMissionStore((s) => s.replanError);
  if (!error) return null;

  let recoveryLabel: string | undefined;
  if (error.reason === 'blocked_by_closure' && error.blockingZoneIds?.length) {
    recoveryLabel = 'Remove blocking zone & replan';
  } else if (error.reason === 'insufficient_battery_reserve' && error.minReturnChargePct !== undefined) {
    recoveryLabel = `Set ${error.droneId} to ${error.minReturnChargePct}% & replan`;
  }

  return (
    <div
      role="alert"
      aria-live="assertive"
      aria-atomic="true"
      className="pointer-events-auto flex w-full max-w-[760px] gap-2 rounded-xl border-[1.5px] border-[#D92D20] bg-[#F6F5F0] px-3 py-2 text-[#141517] shadow-[0_4px_14px_rgba(20,21,23,0.12)]"
    >
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-[#D92D20]" />
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <h2 className="text-xs font-bold">Replan blocked — prior plan retained</h2>
          <span className="rounded border border-[#D92D20]/35 px-1 py-0.5 font-mono text-[10px] leading-none">
            {error.droneId}
          </span>
        </div>
        <p className="text-xs leading-snug">{error.message}</p>
        <div className="flex flex-wrap gap-1.5 pt-1">
          {recoveryLabel && (
            <button
              type="button"
              onClick={missionStore.applyReplanRecovery}
              className="min-h-8 rounded-md bg-[#141517] px-2.5 py-1 text-left text-[11px] font-semibold text-[#F6F5F0] hover:bg-[#141517]/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D92D20]"
            >
              {recoveryLabel}
            </button>
          )}
          <button
            type="button"
            onClick={missionStore.discardPendingEdits}
            className="min-h-8 rounded-md border border-[#141517]/35 px-2.5 py-1 text-[11px] font-semibold hover:border-[#141517] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D92D20]"
          >
            Discard edits
          </button>
        </div>
      </div>
    </div>
  );
}
