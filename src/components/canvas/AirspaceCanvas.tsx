import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Box, Compass } from 'lucide-react';
import type { GridCoord } from '../../types/kestrel';
import { cn } from '../../lib/utils';
import {
  AirspaceScene3D,
  type AirspaceScene3DHandle,
} from './AirspaceScene3D';

export interface AirspaceCanvasHandle {
  gridToClientPx: (coord: GridCoord) => { x: number; y: number } | null;
}

export interface AirspaceCanvasProps {
  className?: string;
  onAnchorPositionChange?: (pos: { x: number; y: number } | null) => void;
}

export const AirspaceCanvas = forwardRef<AirspaceCanvasHandle, AirspaceCanvasProps>(
  function AirspaceCanvas({ className, onAnchorPositionChange }, ref) {
    const sceneRef = useRef<AirspaceScene3DHandle | null>(null);
    const [cameraMode, setCameraMode] = useState<'3d' | 'top'>('3d');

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
          onAnchorPositionChange={onAnchorPositionChange}
        />

        {/* Crisp milled-hardware 3D / Top camera-toggle button */}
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
            onClick={() => setCameraMode('3d')}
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
            onClick={() => setCameraMode('top')}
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
