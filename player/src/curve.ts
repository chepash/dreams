import type { Curve, Vec } from "./data";

// UE3 EInterpCurveMode
const CONSTANT = 2;
const LINEAR = 0;

function hermite(p0: number, t0: number, p1: number, t1: number, a: number): number {
  const a2 = a * a, a3 = a2 * a;
  return (2 * a3 - 3 * a2 + 1) * p0 + (a3 - 2 * a2 + a) * t0 + (a3 - a2) * t1 + (-2 * a3 + 3 * a2) * p1;
}

/** FInterpCurve::Eval for float curves: clamps outside the keys, tangents as stored. */
export function evalFloat(curve: Curve<number> | null | undefined, t: number, fallback: number): number {
  if (!curve || curve.length === 0) return fallback;
  if (curve.length === 1 || t <= curve[0][0]) return curve[0][1];
  const last = curve[curve.length - 1];
  if (t >= last[0]) return last[1];
  let i = 0;
  while (i < curve.length - 2 && t >= curve[i + 1][0]) i++;
  const [in0, out0, , leave0, mode] = curve[i];
  const [in1, out1, arrive1] = curve[i + 1];
  const diff = in1 - in0;
  if (diff <= 0 || mode === CONSTANT) return out0;
  const a = (t - in0) / diff;
  if (mode === LINEAR) return out0 + (out1 - out0) * a;
  return hermite(out0, leave0 * diff, out1, arrive1 * diff, a);
}

export function evalVec(curve: Curve<Vec> | null | undefined, t: number, fallback: Vec): Vec {
  if (!curve || curve.length === 0) return fallback;
  return fallback.map((_, axis) =>
    evalFloat(curve.map(([i, o, a, l, m]) => [i, o[axis], a[axis], l[axis], m]), t, fallback[axis]));
}
