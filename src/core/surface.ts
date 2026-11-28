/**
 * Where a prop sits on its surface (SPEC §4.5). A prop stands on the floor of its cell, hangs
 * on one of its walls, or hangs from its ceiling, at the center of that surface unless it has
 * an `offset`. The offset is a fraction of the surface's size, measured from its center, so
 * each axis runs from -0.5 to 0.5:
 *
 * - floor and ceiling: `u` east, `v` south
 * - walls: `u` to the right as you face the wall from inside the cell, `v` up
 *
 * A prop can also turn about its surface's normal: `rotation` in degrees, clockwise as you
 * look at the surface from inside the cell. At 0 a floor prop faces south and a wall prop
 * stands upright.
 */
import { DELTA, type Facing, type GridPos, type Side } from "./geometry";

export interface SurfaceOffset {
  u: number;
  v: number;
}

export type PropMount = Facing | "floor" | "up";

/** Direction (in grid x/y) that runs to the right along each wall, seen from inside the cell. */
export const WALL_RIGHT: Record<Facing, { x: number; y: number }> = {
  north: { x: 1, y: 0 },
  east: { x: 0, y: 1 },
  south: { x: -1, y: 0 },
  west: { x: 0, y: -1 },
};

/** How far from the center a prop can be moved, so it stays on its surface. */
export const OFFSET_LIMIT = 0.4;

export function mountOf(side: Side | undefined): PropMount {
  return !side || side === "down" ? "floor" : side;
}

/**
 * The point a prop is anchored to: `x`/`y` in grid units, `h` the height above its level's
 * floor as a fraction of the level (0 floor, 1 ceiling). Wall anchors lie on the wall itself.
 */
export function propAnchor(p: { cell: GridPos; side?: Side | undefined; offset?: SurfaceOffset | undefined }): { x: number; y: number; h: number } {
  const u = p.offset?.u ?? 0, v = p.offset?.v ?? 0;
  const cx = p.cell.x + 0.5, cy = p.cell.y + 0.5;
  const mount = mountOf(p.side);
  if (mount === "floor") return { x: cx + u, y: cy + v, h: 0 };
  if (mount === "up") return { x: cx + u, y: cy + v, h: 1 };
  const d = DELTA[mount], r = WALL_RIGHT[mount];
  return { x: cx + d.x * 0.5 + r.x * u, y: cy + d.y * 0.5 + r.y * u, h: 0.5 + v };
}

const clamp = (n: number) => Math.round(Math.max(-OFFSET_LIMIT, Math.min(OFFSET_LIMIT, n)) * 1000) / 1000;

/**
 * The offset that puts a prop at a point on a surface of `cell`, clamped to the surface.
 * `h` (height above the floor, as a fraction of the level) only matters for walls; leave it
 * out to keep the wall offset's height `keepV`. Returns undefined at the center, so the
 * default isn't stored.
 */
export function offsetAt(cell: GridPos, side: Side | undefined, pt: { x: number; y: number; h?: number }, keepV = 0): SurfaceOffset | undefined {
  const cx = cell.x + 0.5, cy = cell.y + 0.5;
  const mount = mountOf(side);
  let u: number, v: number;
  if (mount === "floor" || mount === "up") {
    u = clamp(pt.x - cx);
    v = clamp(pt.y - cy);
  } else {
    const r = WALL_RIGHT[mount];
    u = clamp((pt.x - cx) * r.x + (pt.y - cy) * r.y);
    v = pt.h === undefined ? keepV : clamp(pt.h - 0.5);
  }
  if (Math.abs(u) < 0.03) u = 0;
  if (Math.abs(v) < 0.03) v = 0;
  return u === 0 && v === 0 ? undefined : { u, v };
}

/** A rotation turned by `delta` degrees, kept within [0, 360). */
export function turnRotation(rotation: number | undefined, delta: number): number {
  const r = ((((rotation ?? 0) + delta) % 360) + 360) % 360;
  return Math.round(r * 1000) / 1000;
}
