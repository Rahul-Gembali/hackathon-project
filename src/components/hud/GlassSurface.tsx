import type { CSSProperties, ReactNode } from 'react';
import { cn } from '../../lib/utils';

export interface GlassSurfaceProps {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  live?: boolean;
  tint?: number;
  blur?: number;
  role?: string;
  'aria-label'?: string;
}

// Milled frosted optical glass surface engineered to sit over the live Three.js WebGL diorama
// without spawning extra WebGL2 contexts or starving GPU headroom on mobile/laptops.
export function GlassSurface({
  children,
  className,
  style,
  role,
  'aria-label': ariaLabel,
}: GlassSurfaceProps) {
  return (
    <div
      role={role}
      aria-label={ariaLabel}
      style={style}
      className={cn(
        'glass-sculpted text-[#141517]',
        'shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_18px_42px_-12px_rgba(20,21,23,0.20),0_4px_10px_-2px_rgba(20,21,23,0.08)]',
        className,
      )}
    >
      {children}
    </div>
  );
}
