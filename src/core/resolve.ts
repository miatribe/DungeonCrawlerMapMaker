/**
 * ResolvedMap: a normalized, read-only view of a MapDoc for exporters, renderers and the
 * playtest (SPEC §7). Defaults are filled in, arrays are sorted deterministically, and
 * lookup indexes are attached.
 */
import {
  canonicalEdge, cellKey, comparePos, edgeKey, edgeTo, OPPOSITE, SIDES,
  type CanonicalDir, type CellKey, type Direction, type EdgeKey, type GridPos, type Side,
} from "./geometry";
import type { MapDoc } from "./model";
import type {
  ConnectionType, CustomType, EventRef, FlagDef, Level, MapEvent, Material, ParamValue, Prop, PropType, Start,
} from "./schema";

export interface ResolvedCell {
  key: CellKey;
  pos: GridPos;
  surfaces: Record<Side, string>;
  onEnter?: EventRef;
  onExit?: EventRef;
  tags?: string[];
  data?: Record<string, unknown>;
}

export interface ResolvedEdge {
  key: EdgeKey;
  id?: string;
  from: GridPos;
  to: GridPos;
  dir: CanonicalDir;
  vertical: boolean;
  type: string;
  state: string;
  onUse?: EventRef;
  onBump?: EventRef;
  params?: Record<string, ParamValue>;
  tags?: string[];
  data?: Record<string, unknown>;
}

export interface ResolvedMap {
  id: string;
  name: string;
  cellSize: number;
  levelHeight: number;
  start: Start | null;
  defaults: { wall: string; floor: string; ceiling: string };
  onLoad?: EventRef;
  bounds: { min: GridPos; max: GridPos } | null;
  levels: Level[];
  cells: ResolvedCell[];
  edges: ResolvedEdge[];
  props: Prop[];
  materials: Record<string, Material>;
  connectionTypes: Record<string, ConnectionType>;
  propTypes: Record<string, PropType>;
  customTypes: Record<string, CustomType>;
  events: Record<string, MapEvent>;
  flags: Record<string, FlagDef>;
  tags?: string[];
  data?: Record<string, unknown>;

  cellAt(pos: GridPos): ResolvedCell | undefined;
  edgeAt(cell: GridPos, dir: Direction): ResolvedEdge | undefined;
  edgeById(id: string): ResolvedEdge | undefined;
  propById(id: string): Prop | undefined;
  /** Every edge touching a cell, with the direction it leaves that cell. */
  edgesOf(pos: GridPos): { edge: ResolvedEdge; dir: Direction }[];
}

const sortKeys = <T>(r: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.keys(r).sort().map((k) => [k, r[k]!]));

export function resolve(doc: MapDoc): ResolvedMap {
  const cells: ResolvedCell[] = Object.values(doc.cells)
    .map((c) => {
      const surfaces = {} as Record<Side, string>;
      for (const s of SIDES) {
        surfaces[s] = c.surfaces?.[s] ?? (s === "up" ? doc.defaults.ceiling : s === "down" ? doc.defaults.floor : doc.defaults.wall);
      }
      const rc: ResolvedCell = {
        key: cellKey(c.pos),
        pos: { ...c.pos },
        surfaces,
      };
      if (c.onEnter !== undefined) rc.onEnter = c.onEnter;
      if (c.onExit !== undefined) rc.onExit = c.onExit;
      if (c.tags) rc.tags = c.tags;
      if (c.data) rc.data = c.data;
      return rc;
    })
    .sort((a, b) => comparePos(a.pos, b.pos));

  const edges: ResolvedEdge[] = Object.values(doc.edges)
    .map((e) => {
      const re: ResolvedEdge = {
        key: edgeKey(e),
        from: { ...e.from },
        to: edgeTo(e),
        dir: e.dir,
        vertical: e.dir === "up",
        type: e.type,
        state: e.state,
      };
      if (e.id) re.id = e.id;
      if (e.onUse !== undefined) re.onUse = e.onUse;
      if (e.onBump !== undefined) re.onBump = e.onBump;
      if (e.params) re.params = e.params;
      if (e.tags) re.tags = e.tags;
      if (e.data) re.data = e.data;
      return re;
    })
    .sort((a, b) => comparePos(a.from, b.from) || a.dir.localeCompare(b.dir));

  const cellIdx = new Map(cells.map((c) => [c.key, c]));
  const edgeIdx = new Map(edges.map((e) => [e.key, e]));
  const edgeIdIdx = new Map(edges.flatMap((e) => (e.id ? [[e.id, e] as const] : [])));
  const props = Object.values(doc.props).sort((a, b) => a.id.localeCompare(b.id));
  const propIdx = new Map(props.map((p) => [p.id, p]));
  const byCell = new Map<CellKey, { edge: ResolvedEdge; dir: Direction }[]>();
  for (const e of edges) {
    const push = (p: GridPos, dir: Direction) => {
      const k = cellKey(p);
      (byCell.get(k) ?? byCell.set(k, []).get(k)!).push({ edge: e, dir });
    };
    push(e.from, e.dir);
    push(e.to, OPPOSITE[e.dir]);
  }

  let bounds: ResolvedMap["bounds"] = null;
  if (cells.length) {
    const xs = cells.map((c) => c.pos.x), ys = cells.map((c) => c.pos.y), zs = cells.map((c) => c.pos.z);
    bounds = {
      min: { x: Math.min(...xs), y: Math.min(...ys), z: Math.min(...zs) },
      max: { x: Math.max(...xs), y: Math.max(...ys), z: Math.max(...zs) },
    };
  }

  const r: ResolvedMap = {
    id: doc.id,
    name: doc.name,
    cellSize: doc.cellSize,
    levelHeight: doc.levelHeight,
    start: doc.start,
    defaults: doc.defaults,
    bounds,
    levels: [...doc.levels].sort((a, b) => a.z - b.z),
    cells,
    edges,
    props,
    materials: sortKeys(doc.materials),
    connectionTypes: sortKeys(doc.connectionTypes),
    propTypes: sortKeys(doc.propTypes),
    customTypes: sortKeys(doc.customTypes),
    events: sortKeys(doc.events),
    flags: sortKeys(doc.flags),
    cellAt: (p) => cellIdx.get(cellKey(p)),
    edgeAt: (c, d) => edgeIdx.get(edgeKey(canonicalEdge(c, d))),
    edgeById: (id) => edgeIdIdx.get(id),
    propById: (id) => propIdx.get(id),
    edgesOf: (p) => byCell.get(cellKey(p)) ?? [],
  };
  if (doc.onLoad !== undefined) r.onLoad = doc.onLoad;
  if (doc.tags) r.tags = doc.tags;
  if (doc.data) r.data = doc.data;
  return r;
}
