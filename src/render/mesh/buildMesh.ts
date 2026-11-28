/**
 * Turns a ResolvedMap into renderer-independent geometry (SPEC §9.3): static faces grouped
 * by material, plus "dynamic" parts (doors, gates, hatches, props) whose look depends on
 * runtime state. World space: X = grid x (east), Z = grid y (south), Y = up. One cell is 1
 * unit wide; one level is `levelHeight / cellSize` units tall.
 */
import { DELTA, OPPOSITE, type Facing, type GridPos, type Side } from "../../core/geometry";
import type { ResolvedCell, ResolvedEdge, ResolvedMap } from "../../core/resolve";
import { ladderSide } from "../../core/logic/runtime";
import type { Prop } from "../../core/schema";
import { mountOf, propAnchor } from "../../core/surface";

export type Vec3 = [number, number, number];

export interface Buffers {
  positions: number[];
  normals: number[];
  uvs: number[];
}

export interface HEdgePart {
  kind: "hedge";
  key: string;
  type: string;
  ctKind: string;
  material: string;
  /** Boundary segment endpoints in world X/Z. */
  a: [number, number];
  b: [number, number];
  /** Opening span in world Y. */
  y0: number;
  y1: number;
  /** "x" when the boundary is a line of constant X (east/west sides). */
  plane: "x" | "z";
}

export interface VEdgePart {
  kind: "vedge";
  key: string;
  type: string;
  ctKind: string;
  material: string;
  /** Cell's minimum corner in world X/Z. */
  x: number;
  z: number;
  /** Height of the floor/ceiling boundary. */
  y: number;
  /** Height of the lower cell's floor (for ladders). */
  yLow: number;
  /** Ladders: the lower cell's wall it leans on (null = free-standing in the middle). */
  side: Facing | null;
}

export interface PropPart {
  id: string;
  type: string;
  icon: string;
  color: string;
  /** World position of the prop's base. */
  pos: Vec3;
  /** Wall it hangs on (pointing from the cell center toward that wall), or floor/ceiling. */
  mount: Side | "floor";
  /** Degrees about the surface normal, clockwise as seen from inside the cell. */
  rotation: number;
}

export interface MeshData {
  /** Static faces by material id. */
  groups: Map<string, Buffers>;
  edges: (HEdgePart | VEdgePart)[];
  props: PropPart[];
  /** World units per level. */
  unitY: number;
}

export interface BuildOptions {
  /** Only cells for which this returns true are built (e.g. cutaway above a level). */
  includeCell?: (c: ResolvedCell) => boolean;
  /** Runtime material overrides (setSurface). */
  surface?: (pos: GridPos, side: Side) => string | undefined;
}

const NORMAL: Record<Side, Vec3> = {
  north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0], up: [0, 1, 0], down: [0, -1, 0],
};

function sub(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross(a: Vec3, b: Vec3): Vec3 { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot(a: Vec3, b: Vec3) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function norm(a: Vec3): Vec3 { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

/** Append a polygon (triangle fan), wound so it faces `facing`. */
function poly(buf: Buffers, pts: Vec3[], uvs: [number, number][], facing: Vec3) {
  let n = norm(cross(sub(pts[1]!, pts[0]!), sub(pts[2]!, pts[0]!)));
  let order = pts.map((_, i) => i);
  if (dot(n, facing) < 0) { order = order.reverse(); n = [-n[0], -n[1], -n[2]]; }
  for (let i = 1; i + 1 < order.length; i++) {
    for (const j of [order[0]!, order[i]!, order[i + 1]!]) {
      buf.positions.push(...pts[j]!);
      buf.normals.push(...n);
      buf.uvs.push(...uvs[j]!);
    }
  }
}

export function buildMesh(map: ResolvedMap, opts: BuildOptions = {}): MeshData {
  const unitY = map.levelHeight / map.cellSize;
  const groups = new Map<string, Buffers>();
  const buf = (mat: string) => groups.get(mat) ?? groups.set(mat, { positions: [], normals: [], uvs: [] }).get(mat)!;
  const include = opts.includeCell ?? (() => true);
  const mat = (c: ResolvedCell, side: Side) => opts.surface?.(c.pos, side) ?? c.surfaces[side];
  const Y = (levels: number) => levels * unitY;
  const cells = map.cells.filter(include);
  const included = new Set(cells.map((c) => c.key));

  const edgeOn = (c: ResolvedCell, d: Side) => map.edgesOf(c.pos).find((e) => e.dir === d)?.edge;

  for (const c of cells) {
    const x = c.pos.x, z = c.pos.y;
    const f = c.pos.z, top = c.pos.z + 1;

    // ---- floor ----
    if (!edgeOn(c, "down")) {
      poly(buf(mat(c, "down")), [[x, Y(f), z], [x + 1, Y(f), z], [x + 1, Y(f), z + 1], [x, Y(f), z + 1]], [[x, z], [x + 1, z], [x + 1, z + 1], [x, z + 1]], [0, 1, 0]);
    }

    // ---- ceiling ----
    if (!edgeOn(c, "up")) {
      poly(buf(mat(c, "up")), [[x, Y(top), z], [x + 1, Y(top), z], [x + 1, Y(top), z + 1], [x, Y(top), z + 1]], [[x, z], [x + 1, z], [x + 1, z + 1], [x, z + 1]], [0, -1, 0]);
    }

    // ---- walls: sides with no connection, or whose far side has no cell ----
    for (const side of ["north", "east", "south", "west"] as Facing[]) {
      const e = edgeOn(c, side);
      if (e && map.cellAt(otherEnd(e, c.pos))) continue;
      const [a, b2] = segment(side, x, z);
      const inward = NORMAL[OPPOSITE[side]];
      poly(buf(mat(c, side)), [[a[0], Y(f), a[1]], [b2[0], Y(f), b2[1]], [b2[0], Y(top), b2[1]], [a[0], Y(top), a[1]]], [[0, Y(f)], [1, Y(f)], [1, Y(top)], [0, Y(top)]], inward);
    }
  }

  // ---- connections that have a look of their own ----
  const edges: (HEdgePart | VEdgePart)[] = [];
  for (const e of map.edges) {
    const a = map.cellAt(e.from), b = map.cellAt(e.to);
    if (!(a && included.has(a.key)) && !(b && included.has(b.key))) continue;
    const ct = map.connectionTypes[e.type];
    const ctKind = ct?.kind ?? "custom";
    if (ctKind === "opening" && !e.vertical) continue;
    if (e.vertical) {
      if (!a && !b) continue;
      edges.push({
        kind: "vedge", key: e.key, type: e.type, ctKind,
        material: ct?.material ?? a?.surfaces.up ?? b!.surfaces.down,
        x: e.from.x, z: e.from.y,
        y: Y(e.to.z),
        yLow: Y(e.from.z),
        side: ctKind === "ladder" && a ? ladderSide(map, a.pos) : null,
      });
      continue;
    }
    const side = e.dir as Facing;
    const here = a ?? b!;
    const hereSide = a ? side : (OPPOSITE[side] as Facing);
    const [s0, s1] = segment(hereSide, here.pos.x, here.pos.y);
    edges.push({
      kind: "hedge", key: e.key, type: e.type, ctKind,
      material: ct?.material ?? here.surfaces[hereSide],
      a: s0, b: s1,
      y0: Y(here.pos.z), y1: Y(here.pos.z + 1),
      plane: side === "east" || side === "west" ? "x" : "z",
    });
  }

  // ---- props ----
  const props: PropPart[] = [];
  for (const p of map.props) {
    const c = map.cellAt(p.cell);
    if (!c || !included.has(c.key)) continue;
    const pt = map.propTypes[p.type];
    props.push({ id: p.id, type: p.type, icon: pt?.preview?.icon ?? "generic", color: pt?.preview?.color ?? "#e0a050", ...propPose(p, unitY) });
  }

  return { groups, edges, props, unitY };
}

/** World position and mount of a prop. Wall props stand just off the wall, into the room. */
export function propPose(p: Pick<Prop, "cell" | "side" | "offset" | "rotation">, unitY: number): Pick<PropPart, "pos" | "mount" | "rotation"> {
  const mount = mountOf(p.side);
  const a = propAnchor(p);
  let x = a.x, z = a.y;
  if (mount !== "floor" && mount !== "up") {
    const d = DELTA[mount];
    x -= d.x * 0.04; z -= d.y * 0.04;
  }
  return { pos: [x, (p.cell.z + a.h) * unitY, z], mount, rotation: p.rotation ?? 0 };
}

function otherEnd(e: ResolvedEdge, pos: GridPos): GridPos {
  return e.from.x === pos.x && e.from.y === pos.y && e.from.z === pos.z ? e.to : e.from;
}

/** A cell side as a world X/Z segment. */
function segment(side: Facing, x: number, z: number): [[number, number], [number, number]] {
  switch (side) {
    case "north": return [[x, z], [x + 1, z]];
    case "south": return [[x + 1, z + 1], [x, z + 1]];
    case "west": return [[x, z + 1], [x, z]];
    case "east": return [[x + 1, z], [x + 1, z + 1]];
  }
}

export function triangleCount(m: MeshData): number {
  let n = 0;
  for (const b of m.groups.values()) n += b.positions.length / 9;
  return n;
}
