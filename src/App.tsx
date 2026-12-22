import { useCallback, useState } from 'react';
import { AirspaceCanvas } from './components/canvas/AirspaceCanvas';
import { CommandDock } from './components/hud/CommandDock';
import { EvidenceDrawer } from './components/hud/EvidenceDrawer';
import { MapInspector } from './components/hud/MapInspector';
import { ReplanAlertBanner } from './components/hud/ReplanAlertBanner';
import { TopStrip } from './components/hud/TopStrip';
import { useMissionStore } from './state/missionStore';

export default function App() {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const [firstPerson, setFirstPerson] = useState(false);
  const hasReplanError = useMissionStore((s) => s.replanError !== null);

  const handleAnchorChange = useCallback((pos: { x: number; y: number } | null) => {
    setAnchor(pos);
  }, []);

  return (
    <main className="relative h-dvh w-screen overflow-hidden bg-[#F6F5F0] text-[#141517] select-none">
      <AirspaceCanvas onAnchorPositionChange={handleAnchorChange} onFirstPersonChange={setFirstPerson} />
      <TopStrip />
      <div className="pointer-events-none fixed inset-x-0 bottom-3 z-20 max-h-[calc(100dvh-8rem)] overflow-y-auto px-2.5">
        <div className="flex flex-col items-center gap-2">
          <ReplanAlertBanner />
          <CommandDock />
        </div>
      </div>
      {!hasReplanError && !firstPerson && <MapInspector anchor={anchor} />}
      <EvidenceDrawer />
      <div className="pointer-events-none fixed bottom-2.5 right-3.5 z-10 hidden rounded-md bg-[#F6F5F0]/90 px-2 py-1 font-mono text-[10px] text-[#141517]/80 min-[1410px]:block">
        Simulation assumptions only. Live inputs.
      </div>
    </main>
  );
}
