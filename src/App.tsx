import { useCallback, useState } from 'react';
import { AirspaceCanvas } from './components/canvas/AirspaceCanvas';
import { CommandDock } from './components/hud/CommandDock';
import { EvidenceDrawer } from './components/hud/EvidenceDrawer';
import { MapInspector } from './components/hud/MapInspector';
import { TopStrip } from './components/hud/TopStrip';

export default function App() {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);

  const handleAnchorChange = useCallback((pos: { x: number; y: number } | null) => {
    setAnchor(pos);
  }, []);

  return (
    <main className="relative h-dvh w-screen overflow-hidden bg-[#F6F5F0] text-[#141517] select-none">
      <AirspaceCanvas onAnchorPositionChange={handleAnchorChange} />
      <TopStrip />
      <CommandDock />
      <MapInspector anchor={anchor} />
      <EvidenceDrawer />
      <div className="pointer-events-none fixed bottom-2.5 right-3.5 z-10 hidden font-mono text-[10px] text-[#141517]/55 xl:block">
        Simulation assumptions only. Live inputs.
      </div>
    </main>
  );
}
