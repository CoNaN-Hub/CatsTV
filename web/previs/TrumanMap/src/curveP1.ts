// Control points [x1,y1,x2,y2]. x is elapsed time, y is animation progress.
function cubic(u: number, a: number, b: number) {
  const v = 1 - u;
  return u * (3 * v * (v * a + u * b) + u * u);
}

export function retime(t: number, curve?: number[]): number {
  if (!(t > 0)) return 0;
  if (t >= 1) return 1;
  if (!curve || curve.length !== 4) return t;
  const [x1, y1, x2, y2] = curve;
  if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)
    || x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1 || (x1 === y1 && x2 === y2)) return t;

  // Invert x(u) with bracketed Newton steps. Flat tangents fall back to bisection.
  let low = 0, high = 1, u = t;
  for (let i = 0; i < 48; i++) {
    const error = cubic(u, x1, x2) - t;
    if (error === 0 || high - low < 1e-9) break;
    if (error < 0) low = u;
    else high = u;
    const v = 1 - u;
    const slope = 3 * (v * v * x1 + 2 * u * v * (x2 - x1) + u * u * (1 - x2));
    const next = u - error / slope;
    if (Math.abs(next - u) < 1e-12) { u = next; break; }
    u = next > low && next < high ? next : (low + high) / 2;
  }
  return Math.min(1, Math.max(0, cubic(u, y1, y2)));
}
