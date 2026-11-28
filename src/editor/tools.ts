/**
 * Pointer behavior for each tool. The viewport converts events to world coordinates and
 * calls down/move/up; tools turn gestures into commands. A drag commits one command, so
 * one stroke = one undo step.
 */
import {
  batch, canonicalEdge, cellKey, edgeKey, edgeKeyOf, FACINGS, mountOf, offsetAt, rectPositions, type Command, type Facing, type GridPos,
  type Prop, type ResolvedMap, type Side,
} from "../core";
import * as ops from "../core/ops";
import { hitFace, hitTest, propAt, type Hit, type HitMode } from "../render/canvas2d/hit";
import { useEditor, type MaterialTarget, type ToolId } from "./store";

export interface PointerInfo {
  wx: number;
  wy: number;
  button: number; // 0 left, 2 right
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
}

export const TOOLS: { id: ToolId; name: string; key: string; hint: string }[] = [
  { id: "select", name: "Select", key: "V", hint: "Click a cell, connection or prop to inspect it. Drag a box to select cells, or drag a prop to move it. Shift adds. Delete erases." },
  { id: "room", name: "Room", key: "R", hint: "Drag a rectangle to add a room. Right-drag removes cells." },
  { id: "paint", name: "Paint cells", key: "B", hint: "Drag to paint cells; cells in one stroke open into each other. Right-drag erases." },
  { id: "erase", name: "Erase", key: "E", hint: "Drag over cells to erase them. Click a connection to turn it back into a wall." },
  { id: "edge", name: "Connections", key: "D", hint: "Click a cell edge to place the active connection; click again to cycle its state. Right-click makes a wall. Drag along edges to place many." },
  { id: "material", name: "Material", key: "M", hint: "Click a floor or wall face to paint it. Shift paints the whole room, Alt picks a material, right-click resets." },
  { id: "vertical", name: "Vertical connections", key: "U", hint: "Click a cell to connect it down through its floor (or up through its ceiling) with the active type; click again to cycle its state. Shift uses the other direction. Right-click removes." },
  { id: "prop", name: "Props", key: "P", hint: "Click the middle of a cell to place the active prop on the floor, or near a wall to mount it there. Drag a prop to move it: floor props move across floors, wall props slide along walls, and they stay where you drop them. The Select tool can drag props too. Click one to select it, right-click to delete. In 3D, drag props with any tool, onto any floor, wall or ceiling." },
  { id: "start", name: "Start", key: "T", hint: "Click a cell to put the start there; click it again to turn." },
];

export function hitModeFor(tool: ToolId, target: MaterialTarget): HitMode {
  switch (tool) {
    case "paint": case "room": case "start": case "vertical": return "cell";
    case "prop": return "auto";
    case "edge": return "edge";
    case "material": return target === "auto" ? "auto" : "cell";
    default: return "auto";
  }
}

const S = () => useEditor.getState();

interface Drag {
  tool: ToolId;
  button: number;
  shift: boolean;
  startX: number;
  startY: number;
  moved: boolean;
  cells: Map<string, GridPos>;
  edges: Map<string, { cell: GridPos; dir: Facing }>;
  faces: Map<string, { pos: GridPos; side: Side }>;
  /** Prop being dragged by the Prop tool. */
  propId?: string;
}

let drag: Drag | null = null;

const hit = (p: PointerInfo, mode: HitMode): Hit => hitTest(p.wx, p.wy, S().level, mode);
const propUnder = (p: PointerInfo) => propAt(S().resolved.props, p.wx, p.wy, S().level);

export function pointerHover(p: PointerInfo | null): void {
  const s = S();
  if (!p) {
    s.set({ hover: null, hoverProp: null, cursor: null });
    return;
  }
  const wantsProps = s.tool === "select" || s.tool === "prop" || !!s.pick?.kinds.includes("prop");
  const hp = wantsProps ? propUnder(p) : undefined;
  s.set({
    hover: hp ? null : hit(p, s.pick ? (s.pick.kinds.includes("edge") ? "auto" : "cell") : hitModeFor(s.tool, s.materialTarget)),
    hoverProp: hp?.id ?? null,
    cursor: { x: Math.floor(p.wx), y: Math.floor(p.wy) },
  });
}

/** Answer a pending "pick on map" request with whatever is under the pointer. */
function answerPick(p: PointerInfo): void {
  const s = S();
  const req = s.pick!;
  // Resolve before clearing `pick`: clearing it resolves a still-pending request with null.
  const done = (r: Parameters<typeof req.resolve>[0]) => { req.resolve(r); s.set({ pick: null }); };
  if (p.button === 2) { s.set({ pick: null }); return; }
  if (req.kinds.includes("prop")) {
    const pr = propUnder(p);
    if (pr) { done({ kind: "prop", id: pr.id }); return; }
  }
  const h = hit(p, req.kinds.includes("edge") ? "auto" : "cell");
  if (req.kinds.includes("edge") && h.kind === "edge") {
    const k = edgeKeyOf(h.cell, h.dir);
    if (s.doc.edges[k]) { done({ kind: "edge", key: k }); return; }
  }
  if (req.kinds.includes("cell")) {
    const pos = h.kind === "cell" ? h.pos : h.cell;
    if (s.doc.cells[cellKey(pos)]) { done({ kind: "cell", pos }); return; }
  }
  s.notify(`Nothing to pick there. ${req.prompt} (Esc or right-click cancels)`, "error");
}

export function pointerDown(p: PointerInfo): void {
  const s = S();
  if (s.pick) { answerPick(p); return; }
  drag = {
    tool: s.tool, button: p.button, shift: p.shift, startX: p.wx, startY: p.wy, moved: false,
    cells: new Map(), edges: new Map(), faces: new Map(),
  };
  // the Props and Select tools can both grab a prop and drag it
  if ((s.tool === "prop" || s.tool === "select") && p.button === 0) {
    const pr = propUnder(p);
    if (pr) drag.propId = pr.id;
  }
  if (s.tool === "material" && p.alt && p.button === 0) {
    pickMaterial(p);
    drag = null;
    return;
  }
  extend(p);
}

export function pointerMove(p: PointerInfo): void {
  pointerHover(p);
  if (!drag) return;
  // props move by small amounts, so a short drag already counts
  if (Math.hypot(p.wx - drag.startX, p.wy - drag.startY) > (drag.propId ? 0.06 : 0.3)) drag.moved = true;
  extend(p);
}

export function pointerUp(p: PointerInfo): void {
  if (!drag) return;
  const d = drag;
  drag = null;
  S().set({ preview: null, propDrag: null });
  if (d.propId) dropProp(d, p);
  else finish(d, p);
}

export function cancelDrag(): void {
  drag = null;
  S().set({ preview: null, propDrag: null });
}

/**
 * Where a dragged prop would land. In 2D a prop stays on its kind of surface: a floor (or
 * ceiling) prop moves freely across the floors (or ceilings) of any cell, and a wall prop
 * slides along the nearest wall of the cell under the pointer, keeping its height, which 2D
 * can't show. Changing the kind of surface is for the Inspector or the 3D view. Null outside
 * any cell.
 */
export function propTarget(prev: Prop, p: { wx: number; wy: number }, z: number, cellExists: (pos: GridPos) => boolean): Prop | null {
  const wall = mountOf(prev.side) !== "floor" && mountOf(prev.side) !== "up";
  const h = hitTest(p.wx, p.wy, z, wall ? "edge" : "cell");
  const cell = h.kind === "cell" ? h.pos : h.cell;
  if (!cellExists(cell)) return null;
  const side = h.kind === "edge" ? h.dir : prev.side === "up" ? "up" : undefined;
  const out: Prop = { ...prev, cell };
  delete out.side;
  delete out.offset;
  const offset = offsetAt(cell, side, { x: p.wx, y: p.wy }, prev.offset?.v ?? 0);
  if (side) out.side = side;
  if (offset) out.offset = offset;
  return out;
}

/** Finish dragging a prop: a click selects it, a drag moves it. */
function dropProp(d: Drag, p: PointerInfo) {
  const s = S();
  const id = d.propId!;
  if (!d.moved) { s.select({ props: [id] }, d.tool === "select" && d.shift); return; }
  const prev = s.doc.props[id];
  const to = prev && propTarget(prev, p, s.level, (c) => !!s.doc.cells[cellKey(c)]);
  if (!to) { s.notify("Props must sit in a cell.", "error"); return; }
  s.exec(ops.updateProp(id, { cell: to.cell, side: to.side, offset: to.offset }));
  s.select({ props: [id] });
}

/** Accumulate the gesture and update the preview. */
function extend(p: PointerInfo) {
  const d = drag!;
  const s = S();
  const z = s.level;
  if (d.propId) {
    if (!d.moved) return;
    const prev = s.doc.props[d.propId];
    const to = prev ? propTarget(prev, p, z, (c) => !!s.doc.cells[cellKey(c)]) : null;
    // the prop itself shows where it lands; the cell is only marked when it can't go there
    s.set({ propDrag: to, preview: to ? null : { cells: [{ x: Math.floor(p.wx), y: Math.floor(p.wy), z }], mode: "remove" } });
    return;
  }
  switch (d.tool) {
    case "prop":
      break;
    case "paint":
    case "erase": {
      const h = hit(p, d.tool === "erase" ? "auto" : "cell");
      if (d.tool === "erase" && !d.moved && h.kind === "edge") break; // maybe an edge click
      const pos = h.kind === "cell" ? h.pos : h.cell;
      d.cells.set(cellKey(pos), pos);
      const remove = d.tool === "erase" || d.button === 2;
      s.set({ preview: { cells: [...d.cells.values()], mode: remove ? "remove" : "add" } });
      break;
    }
    case "room":
    case "select": {
      if (d.tool === "select" && !d.moved) break;
      const a = { x: Math.floor(d.startX), y: Math.floor(d.startY), z };
      const b = { x: Math.floor(p.wx), y: Math.floor(p.wy), z };
      const cells = rectPositions(a, b);
      d.cells = new Map(cells.map((c) => [cellKey(c), c]));
      s.set({ preview: { cells, mode: d.tool === "select" ? "select" : d.button === 2 ? "remove" : "add" } });
      break;
    }
    case "edge": {
      const h = hit(p, "edge");
      if (h.kind !== "edge") break;
      const k = edgeKey(canonicalEdge(h.cell, h.dir));
      d.edges.set(k, { cell: h.cell, dir: h.dir });
      break;
    }
    case "material": {
      for (const f of materialFaces(p, d.shift)) d.faces.set(`${cellKey(f.pos)}:${f.side}`, f);
      s.set({ preview: { cells: [...new Map([...d.faces.values()].map((f) => [cellKey(f.pos), f.pos])).values()], mode: d.button === 2 ? "remove" : "add" } });
      break;
    }
  }
}

function finish(d: Drag, p: PointerInfo) {
  const s = S();
  const z = s.level;
  const exists = (pos: GridPos) => !!s.doc.cells[cellKey(pos)];
  switch (d.tool) {
    case "prop": {
      const f = hitFace(p.wx, p.wy, z);
      const side = f.side === "down" ? undefined : f.side;
      if (d.button === 2) {
        const pr = propUnder(p) ?? s.resolved.props.find((x) => x.cell.x === f.pos.x && x.cell.y === f.pos.y && x.cell.z === z);
        if (pr) s.exec(ops.removeProp(pr.id));
        return;
      }
      if (!exists(f.pos)) { s.notify("Click inside a cell to place a prop.", "error"); return; }
      if (!s.doc.propTypes[s.activeProp]) { s.notify("Choose a prop type first.", "error"); return; }
      const { command, id } = ops.addProp(s.doc, { type: s.activeProp, cell: f.pos, ...(side && { side }) });
      s.exec(command);
      s.select({ props: [id] });
      return;
    }
    case "vertical": {
      const h = hit(p, "cell");
      if (h.kind !== "cell") return;
      if (!exists(h.pos)) { s.notify("Click an existing cell to connect it up or down.", "error"); return; }
      const dir = d.shift ? (s.verticalDir === "up" ? "down" : "up") : s.verticalDir;
      if (d.button === 2) { s.exec(ops.connectVertical(h.pos, dir, null)); return; }
      const type = s.activeVertical;
      const k = edgeKeyOf(h.pos, dir);
      const existing = s.doc.edges[k];
      if (existing && existing.type === type) {
        const states = Object.keys(s.doc.connectionTypes[type]?.states ?? {});
        if (states.length > 1) {
          const next = states[(states.indexOf(existing.state) + 1) % states.length]!;
          s.exec(ops.updateEdge(k, { state: next }));
        }
        return;
      }
      s.exec(ops.connectVertical(h.pos, dir, type, { createMissing: s.createMissing }));
      return;
    }
    case "paint": {
      const cells = [...d.cells.values()];
      if (!cells.length) return;
      s.exec(d.button === 2 ? ops.removeCells(cells.filter(exists)) : ops.paintCells(cells));
      return;
    }
    case "room": {
      const cells = [...d.cells.values()];
      if (!cells.length) return;
      s.exec(d.button === 2 ? ops.removeCells(cells.filter(exists)) : ops.paintCells(cells));
      return;
    }
    case "erase": {
      if (!d.moved) {
        const h = hit(p, "auto");
        if (h.kind === "edge") {
          if (s.doc.edges[edgeKeyOf(h.cell, h.dir)]) { s.exec(ops.setEdge(h, null)); return; }
          d.cells.set(cellKey(h.cell), h.cell);
        }
      }
      const cells = [...d.cells.values()].filter(exists);
      if (cells.length) s.exec(ops.removeCells(cells));
      return;
    }
    case "edge": {
      const list = [...d.edges.values()];
      if (!list.length) return;
      if (d.button === 2) {
        s.exec(batch("Make walls", list.map((e) => ops.setEdge(e, null))));
        return;
      }
      const type = s.activeConnection;
      if (list.length === 1) {
        const e = list[0]!;
        const existing = s.doc.edges[ops.edgeKeyAt(e)];
        if (existing && existing.type === type) {
          const states = Object.keys(s.doc.connectionTypes[type]?.states ?? {});
          const next = states[(states.indexOf(existing.state) + 1) % states.length] ?? existing.state;
          s.exec(ops.setEdge(e, type, { state: next }));
          return;
        }
      }
      s.exec(batch(list.length > 1 ? `Place ${list.length} connections` : "Set connection", list.map((e) => ops.setEdge(e, type))));
      return;
    }
    case "material": {
      const faces = [...d.faces.values()].filter((f) => exists(f.pos));
      if (!faces.length) return;
      const mat = d.button === 2 ? null : s.activeMaterial;
      s.exec(batch(mat ? "Paint material" : "Reset material", faces.map((f) => ops.setSurface([f.pos], f.side, mat))));
      return;
    }
    case "start": {
      const h = hit(p, "cell");
      if (h.kind !== "cell" || !exists(h.pos)) return;
      const cur = s.doc.start;
      const same = cur && cur.cell.x === h.pos.x && cur.cell.y === h.pos.y && cur.cell.z === h.pos.z;
      const facing = same ? FACINGS[(FACINGS.indexOf(cur.facing) + 1) % 4]! : (cur?.facing ?? "east");
      s.exec(ops.setStart({ cell: h.pos, facing }));
      return;
    }
    case "select": {
      if (d.moved) {
        const cells = [...d.cells.values()].filter(exists).map(cellKey);
        s.select({ cells }, d.shift);
        return;
      }
      const pr = propUnder(p);
      if (pr) { s.select({ props: [pr.id] }, d.shift); return; }
      const h = hit(p, "auto");
      if (h.kind === "edge") {
        const k = edgeKeyOf(h.cell, h.dir);
        if (s.doc.edges[k]) { s.select({ edges: [k] }, d.shift); return; }
      }
      const pos = h.kind === "cell" ? h.pos : h.cell;
      if (!exists(pos)) { if (!d.shift) s.clearSelection(); return; }
      s.select({ cells: [cellKey(pos)] }, d.shift);
      return;
    }
  }
  void z;
}

/** Faces the material tool would paint at this pointer position. */
function materialFaces(p: PointerInfo, flood: boolean): { pos: GridPos; side: Side }[] {
  const s = S();
  const z = s.level;
  const target = s.materialTarget;
  let pos: GridPos;
  let sides: Side[];
  if (target === "auto") {
    const f = hitFace(p.wx, p.wy, z);
    pos = f.pos;
    sides = [f.side];
  } else {
    pos = { x: Math.floor(p.wx), y: Math.floor(p.wy), z };
    sides = target === "floor" ? ["down"] : target === "ceiling" ? ["up"] : target === "walls" ? [...FACINGS] : [...FACINGS, "up", "down"];
  }
  const cells = flood ? floodRoom(s.resolved, pos) : [pos];
  return cells.flatMap((c) => sides.map((side) => ({ pos: c, side })));
}

function pickMaterial(p: PointerInfo) {
  const s = S();
  const f = hitFace(p.wx, p.wy, s.level);
  const c = s.resolved.cellAt(f.pos);
  if (!c) return;
  const mat = c.surfaces[s.materialTarget === "ceiling" ? "up" : f.side];
  s.set({ activeMaterial: mat });
  s.notify(`Picked material "${mat}"`);
}

/** Cells reachable from `start` on its level through any connection (doors included): "the room". */
export function floodRoom(map: ResolvedMap, start: GridPos): GridPos[] {
  if (!map.cellAt(start)) return [start];
  const seen = new Map<string, GridPos>();
  const stack = [start];
  while (stack.length) {
    const p = stack.pop()!;
    const k = cellKey(p);
    if (seen.has(k)) continue;
    seen.set(k, p);
    for (const { edge } of map.edgesOf(p)) {
      if (edge.vertical) continue;
      const kind = map.connectionTypes[edge.type]?.kind;
      if (kind !== "opening") continue; // doors and gates bound a room
      for (const q of [edge.from, edge.to]) if (map.cellAt(q) && !seen.has(cellKey(q))) stack.push(q);
    }
  }
  return [...seen.values()];
}

/** Delete whatever is selected. */
export function deleteSelection(): void {
  const s = S();
  const cmds: Command[] = [];
  for (const k of s.selection.edges) {
    const e = s.doc.edges[k];
    if (e) cmds.push(ops.setEdge({ cell: e.from, dir: e.dir }, null));
  }
  for (const id of s.selection.props) cmds.push(ops.removeProp(id));
  const cells = s.selection.cells.map((k) => s.doc.cells[k]?.pos).filter((p): p is GridPos => !!p);
  if (cells.length) cmds.push(ops.removeCells(cells));
  if (cmds.length) {
    s.exec(batch("Delete selection", cmds));
    s.clearSelection();
  }
}
