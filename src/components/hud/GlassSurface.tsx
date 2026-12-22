import { Component, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { GlassCard } from '../liquid-glass/glass-card';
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

const MATTE_FALLBACK_CLASS =
  'border border-[#DCD8CC] bg-[#F6F5F0]/92 text-[#141517] shadow-[0_8px_24px_rgba(20,21,23,0.08)] backdrop-blur-md';

function detectWebGL2(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    return Boolean(gl);
  } catch {
    return false;
  }
}

function useCanUseLiquidGlass(): boolean {
  const [canUse, setCanUse] = useState(false);

  useEffect(() => {
    const hasWebGL2 = detectWebGL2();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const reducedTransparency = window.matchMedia('(prefers-reduced-transparency: reduce)');

    const evaluate = () => {
      setCanUse(hasWebGL2 && !reducedMotion.matches && !reducedTransparency.matches);
    };

    evaluate();
    reducedMotion.addEventListener('change', evaluate);
    reducedTransparency.addEventListener('change', evaluate);
    return () => {
      reducedMotion.removeEventListener('change', evaluate);
      reducedTransparency.removeEventListener('change', evaluate);
    };
  }, []);

  return canUse;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class GlassErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

export function GlassSurface({
  children,
  className,
  style,
  live = true,
  tint = 0.8,
  blur = 4,
  role,
  'aria-label': ariaLabel,
}: GlassSurfaceProps) {
  const canUseGlass = useCanUseLiquidGlass();

  const matte = (
    <div
      role={role}
      aria-label={ariaLabel}
      style={style}
      className={cn(MATTE_FALLBACK_CLASS, className)}
    >
      {children}
    </div>
  );

  if (!canUseGlass) return matte;

  return (
    <GlassErrorBoundary fallback={matte}>
      <GlassCard
        role={role}
        aria-label={ariaLabel}
        live={live}
        tint={tint}
        blur={blur}
        style={style}
        className={cn(
          'border border-[#DCD8CC]/80 text-[#141517] shadow-[0_8px_28px_rgba(20,21,23,0.10)]',
          className,
        )}
      >
        <div className="relative z-10">{children}</div>
      </GlassCard>
    </GlassErrorBoundary>
  );
}
