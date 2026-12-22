import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Box, CloudSun, Compass, Mountain, Tags } from 'lucide-react';
import type { GridCoord } from '../../types/kestrel';
import { cn } from '../../lib/utils';
import {
  AirspaceScene3D,
  type AirspaceScene3DHandle,
  type SceneLayers,
} from './AirspaceScene3D';

const LAYERS = [
  { key: 'atmosphere', label: 'Atmosphere', icon: CloudSun },
  { key: 'landscape', label: 'Landscape', icon: Mountain },
  { key: 'labels', label: 'Labels', icon: Tags },
] as const;

export interface AirspaceCanvasHandle {
  gridToClientPx: (coord: GridCoord) => { x: number; y: number } | null;
}

export interface AirspaceCanvasProps {
  className?: string;
  onAnchorPositionChange?: (pos: { x: number; y: number } | null) => void;
  onFirstPersonChange?: (active: boolean) => void;
}

export const AirspaceCanvas = forwardRef<AirspaceCanvasHandle, AirspaceCanvasProps>(
  function AirspaceCanvas({ className, onAnchorPositionChange, onFirstPersonChange }, ref) {
    const sceneRef = useRef<AirspaceScene3DHandle | null>(null);
    const [cameraMode, setCameraMode] = useState<'3d' | 'top'>('3d');

    const [layers, setLayers] = useState<SceneLayers>({
      atmosphere: true, landscape: true, labels: true,
    });

    useImperativeHandle(ref, () => ({
      gridToClientPx(coord: GridCoord) {
        return sceneRef.current?.gridToClientPx(coord) ?? null;
      },
    }));

    return (
      <div className={cn('relative h-full w-full overflow-hidden bg-[#F6F5F0]', className)}>
        <AirspaceScene3D
          ref={sceneRef}
          cameraMode={cameraMode}
          layers={layers}
          onAnchorPositionChange={onAnchorPositionChange}
          onFirstPersonChange={onFirstPersonChange}
        />

        <div
          role="group"
          aria-label="Map layers"
          className="fixed right-2.5 top-[132px] z-10 flex gap-0.5 rounded-full border border-[#DCD8CC] bg-[#F6F5F0]/95 p-0.5 shadow-md backdrop-blur-md md:right-[136px] md:top-[54px]"
        >
          {LAYERS.map(({ key, label, icon: Icon }) => (
            <button
              type="button"
              key={key}
              aria-pressed={layers[key]}
              onClick={() => setLayers(current => ({ ...current, [key]: !current[key] }))}
              className={cn(
                'inline-flex min-h-[28px] items-center gap-1 rounded-full border px-2.5 text-[10.5px] font-semibold transition-colors md:min-h-[26px]',
                layers[key]
                  ? 'border-[#141517]/10 bg-white text-[#141517] shadow-sm'
                  : 'border-transparent text-[#141517]/65 hover:bg-white/60',
              )}
            >
              <Icon aria-hidden="true" className={cn('size-3.5', layers[key] && 'text-[#CF4C19]')} />
              {label}
            </button>
          ))}
        </div>
        <div
          role="group"
          aria-label="Camera perspective"
          className={cn(
            'fixed right-2.5 top-[92px] z-10 flex items-center rounded-full border border-[#DCD8CC] bg-[#F6F5F0]/90 p-0.5 md:right-4 md:top-[54px]',
            'shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_6px_18px_-4px_rgba(20,21,23,0.14)] backdrop-blur-md',
          )}
        >
          <button
            type="button"
            aria-pressed={cameraMode === '3d'}
            onClick={() => cameraMode === '3d' ? sceneRef.current?.showOverview() : setCameraMode('3d')}
            className={cn(
              'inline-flex min-h-[26px] items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold transition-all active:scale-[0.96]',
              cameraMode === '3d'
                ? 'bg-[#141517] text-[#F6F5F0] shadow-[0_2px_6px_rgba(20,21,23,0.22)]'
                : 'text-[#141517]/70 hover:text-[#141517]',
            )}
          >
            <Box className="size-3 shrink-0" />
            <span>3D</span>
          </button>
          <button
            type="button"
            aria-pressed={cameraMode === 'top'}
            onClick={() => cameraMode === 'top' ? sceneRef.current?.showOverview() : setCameraMode('top')}
            className={cn(
              'inline-flex min-h-[26px] items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold transition-all active:scale-[0.96]',
              cameraMode === 'top'
                ? 'bg-[#141517] text-[#F6F5F0] shadow-[0_2px_6px_rgba(20,21,23,0.22)]'
                : 'text-[#141517]/70 hover:text-[#141517]',
            )}
          >
            <Compass className="size-3 shrink-0" />
            <span>Top</span>
          </button>
        </div>
      </div>
    );
  },
);
