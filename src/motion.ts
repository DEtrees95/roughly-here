// Shared reduced-motion query helper so CSS, tickers, and WebGL stay in step.
const reducedMotionQuery =
  typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

export function prefersReducedMotion(): boolean {
  return Boolean(reducedMotionQuery?.matches);
}

export function onReducedMotionChange(fn: () => void): () => void {
  reducedMotionQuery?.addEventListener?.('change', fn);
  return () => reducedMotionQuery?.removeEventListener?.('change', fn);
}
