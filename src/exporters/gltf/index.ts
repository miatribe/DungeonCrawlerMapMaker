/**
 * The mesh exporter: writes the built level as glTF 2.0 binary (.glb) for editing in Blender or
 * importing straight into an engine. The grid data (JSON export) stays the source of truth for
 * movement and logic; this file is only the look. It uses the same axes and scale, so the two
 * line up: X = x·cellSize (east), Y = z·levelHeight (up), Z = y·cellSize (south, north = −Z).
 *
 * Scene layout (see docs/EXPORT_FORMAT.md §8):
 *   <map name>            root; extras.dcmm has the map id, cellSize and levelHeight
 *     Level_<z>           static floors, ceilings and walls of one level, origin on its floor
 *     Connections         doors, gates, hatches, ladders… one node each, at rest (closed) pose
 *     Props               one placeholder (or empty) per prop, at its position and rotation
 *     PlayerStart         empty at the start cell, facing the start direction
 */
import type { Facing } from "../../core/geometry";
import type { ResolvedMap } from "../../core/resolve";
import { APP_NAME, APP_VERSION } from "../../core/version";
import { buildMesh, type Buffers, type HEdgePart, type PropPart, type VEdgePart } from "../../render/mesh/buildMesh";
import type { Exporter } from "../types";
import { writeGlb, type GltfMaterial, type GltfMesh, type GltfNode, type GltfPrimitive } from "./glb";

export interface MeshExportOptions extends Record<string, unknown> {
  doubleSided: boolean;
  includeConnections: boolean;
  includeProps: boolean;
  propPlaceholders: boolean;
}

type V3 = [number, number, number];
type Quat = [number, number, number, number];

const YAW: Record<Facing, number> = { north: 0, west: Math.PI / 2, south: Math.PI, east: -Math.PI / 2 };

const qY = (a: number): Quat => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
const qX = (a: number): Quat => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
const qZ = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];
function qMul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
const isIdentity = (q: Quat) => Math.abs(q[3]) > 1 - 1e-9;
const round = (n: number) => Math.round(n * 1e6) / 1e6 + 0; // + 0 turns -0 into 0

/** sRGB hex color → linear RGBA (glTF base colors are linear). */
export function hexToLinear(hex: string): [number, number, number, number] {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h.slice(0, 6), 16);
  const lin = (c: number) => { c /= 255; return round(c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4); };
  return Number.isNaN(n) ? [1, 0, 1, 1] : [lin((n >> 16) & 255), lin((n >> 8) & 255), lin(n & 255), 1];
}

/** Node-name-safe form of an id or edge key ("3,2,0:east" → "3_2_0_east"). */
const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "_");
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Accumulates indexed geometry by material, in a node's local frame (cell units). */
class PartBuilder {
  readonly prims = new Map<string, GltfPrimitive & { weld?: Map<string, number> }>();
  constructor(private scale: number) {}

  private prim(mat: string) {
    let p = this.prims.get(mat);
    if (!p) this.prims.set(mat, (p = { material: -1, positions: [], normals: [], uvs: [], indices: [] }));
    return p;
  }

  /** An axis-aligned box of size (w, h, d) centered at c. Faces wind outward. */
  box(mat: string, w: number, h: number, d: number, c: V3): void {
    const p = this.prim(mat);
    const half: V3 = [w / 2, h / 2, d / 2];
    const faces: [V3, V3, V3][] = [ // normal, u, v with u × v = normal
      [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
      [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
      [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
    ];
    for (const [n, u, v] of faces) {
      const base = p.positions.length / 3;
      const ext = (a: V3) => Math.abs(a[0]) * w + Math.abs(a[1]) * h + Math.abs(a[2]) * d;
      for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        for (let i = 0; i < 3; i++) p.positions.push(round((c[i]! + n[i]! * half[i]! + su * u[i]! * half[i]! + sv * v[i]! * half[i]!) * this.scale));
        p.normals.push(...n);
        p.uvs.push(round(((su + 1) / 2) * ext(u) * this.scale), round(((1 - sv) / 2) * ext(v) * this.scale));
      }
      p.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  /** Non-indexed triangles from buildMesh, welded, shifted by `offset` (cell units). */
  triangles(mat: string, b: Buffers, offset: V3): void {
    const p = this.prim(mat);
    const weld = (p.weld ??= new Map());
    for (let i = 0; i < b.positions.length / 3; i++) {
      const pos = [0, 1, 2].map((k) => round((b.positions[i * 3 + k]! - offset[k]!) * this.scale));
      const nrm = [0, 1, 2].map((k) => round(b.normals[i * 3 + k]!));
      const uv = [round(b.uvs[i * 2]!), round(b.uvs[i * 2 + 1]!)];
      const key = [...pos, ...nrm, ...uv].join(",");
      let idx = weld.get(key);
      if (idx === undefined) {
        idx = p.positions.length / 3;
        weld.set(key, idx);
        p.positions.push(...pos);
        p.normals.push(...nrm);
        p.uvs.push(...uv);
      }
      p.indices.push(idx);
    }
  }

  get empty() { return this.prims.size === 0; }
}

export function buildGltfScene(map: ResolvedMap, options: MeshExportOptions) {
  const k = map.cellSize; // cell units → world units (buildMesh's Y already counts levels in cell units)
  const unitY = map.levelHeight / map.cellSize;
  const nodes: GltfNode[] = [];
  const meshes: GltfMesh[] = [];
  const materials: GltfMaterial[] = [];
  const matIndex = new Map<string, number>();
  const warnings: string[] = [];

  const material = (key: string, name: string, color: string, extras?: Record<string, unknown>) => {
    let i = matIndex.get(key);
    if (i === undefined) {
      i = materials.length;
      materials.push({ name, color: hexToLinear(color), doubleSided: options.doubleSided, ...(extras && { extras }) });
      matIndex.set(key, i);
    }
    return i;
  };
  const mapMaterial = (id: string) => {
    const m = map.materials[id];
    return material(`m:${id}`, id, m?.color ?? "#ff00ff", { dcmm: { materialId: id, name: m?.name ?? id } });
  };
  const resolveMat = (key: string): number => {
    if (key.startsWith("prop:")) {
      const type = key.slice(5);
      return material(key, `prop_${type}`, map.propTypes[type]?.preview?.color ?? "#e0a050", { dcmm: { propType: type } });
    }
    if (key === "__metal") return material(key, "dcmm_metal", "#c9a227");
    if (key === "__dark") return material(key, "dcmm_dark", "#3a3f45");
    return mapMaterial(key);
  };
  const addNode = (n: GltfNode) => { nodes.push(n); return nodes.length - 1; };
  const meshOf = (name: string, b: PartBuilder): number | undefined => {
    if (b.empty) return undefined;
    const prims: GltfPrimitive[] = [...b.prims].sort(([a], [c]) => a.localeCompare(c)).map(([key, p]) => ({
      material: resolveMat(key), positions: p.positions, normals: p.normals, uvs: p.uvs, indices: p.indices,
    }));
    meshes.push({ name, primitives: prims });
    return meshes.length - 1;
  };
  const sc = (v: V3): V3 => [round(v[0] * k), round(v[1] * k), round(v[2] * k)];
  const pose = (t: V3, q?: Quat): Pick<GltfNode, "translation" | "rotation"> => ({
    translation: sc(t),
    ...(q && !isIdentity(q) && { rotation: q.map(round) as Quat }),
  });

  const root = addNode({
    name: map.name || map.id,
    children: [],
    extras: { dcmm: { mapId: map.id, cellSize: map.cellSize, levelHeight: map.levelHeight, axes: "x east, y up, z south (north = -z)" } },
  });
  const children = nodes[root]!.children!;

  // ---- static geometry, one node per level ----
  const zs = [...new Set(map.cells.map((c) => c.pos.z))].sort((a, b) => a - b);
  for (const z of zs) {
    const m = buildMesh(map, { includeCell: (c) => c.pos.z === z });
    const b = new PartBuilder(k);
    const off: V3 = [0, z * unitY, 0];
    for (const [mat, buf] of [...m.groups].sort(([a], [c]) => a.localeCompare(c))) b.triangles(mat, buf, off);
    const name = `Level_${z}`;
    const levelName = map.levels.find((l) => l.z === z)?.name;
    children.push(addNode({
      name, mesh: meshOf(name, b), ...pose(off),
      extras: { dcmm: { kind: "level", z, ...(levelName && { name: levelName }) } },
    }));
  }

  const full = buildMesh(map);

  // ---- connections ----
  // Vertical openings are just holes, which the level mesh already has.
  const connections = full.edges.filter((e) => e.ctKind !== "opening");
  if (options.includeConnections && connections.length) {
    const group: GltfNode = { name: "Connections", children: [] };
    const gi = addNode(group);
    children.push(gi);
    for (const e of connections) {
      const edge = map.edges.find((x) => x.key === e.key)!;
      const label = `${title(e.ctKind)}_${safe(edge.id ?? e.key)}`;
      const { b, t, q, origin } = e.kind === "hedge" ? hedgeGeometry(map, e, k) : vedgeGeometry(e, k);
      group.children!.push(addNode({
        name: label, mesh: meshOf(label, b), ...pose(t, q),
        extras: { dcmm: strip({
          kind: "connection", key: e.key, id: edge.id, type: e.type, connectionKind: e.ctKind, state: edge.state,
          from: edge.from, dir: edge.dir, origin, tags: edge.tags, data: edge.data,
        }) },
      }));
    }
  }

  // ---- props ----
  if (options.includeProps && full.props.length) {
    const group: GltfNode = { name: "Props", children: [] };
    const gi = addNode(group);
    children.push(gi);
    for (const p of full.props) {
      const prop = map.props.find((x) => x.id === p.id)!;
      const label = `Prop_${safe(p.id)}`;
      let mesh: number | undefined;
      if (options.propPlaceholders) {
        const b = new PartBuilder(k);
        propPlaceholder(b, p);
        mesh = meshOf(label, b);
      }
      group.children!.push(addNode({
        name: label, mesh, ...pose(p.pos, propRotation(p)),
        extras: { dcmm: strip({
          kind: "prop", id: p.id, type: p.type, state: prop.state, cell: prop.cell, side: prop.side ?? "down",
          rotation: prop.rotation ?? 0, tags: prop.tags, data: prop.data,
        }) },
      }));
    }
  }

  // ---- player start ----
  if (map.start) {
    const c = map.start.cell;
    children.push(addNode({
      name: "PlayerStart", ...pose([c.x + 0.5, c.z * unitY, c.y + 0.5], qY(YAW[map.start.facing])),
      extras: { dcmm: { kind: "start", cell: c, facing: map.start.facing, note: "faces -Z in its own frame" } },
    }));
  }

  if (!map.cells.length) warnings.push("The map has no cells, so the mesh is empty.");

  return {
    scene: { generator: `${APP_NAME} ${APP_VERSION}`, roots: [root], nodes, meshes, materials },
    warnings,
  };
}

/**
 * Wall-plane connections. The node sits on the hinge line (endpoint `a`, at the floor) with
 * local +X along the wall, so a door swings about its own Y axis and a gate slides up its Y.
 */
function hedgeGeometry(map: ResolvedMap, e: HEdgePart, k: number) {
  const b = new PartBuilder(k);
  const h = Math.max(0.05, e.y1 - e.y0);
  const ct = map.connectionTypes[e.type];
  const mat = e.material;
  let origin = "hinge";
  if (e.ctKind === "door" || (e.ctKind === "custom" && Object.values(ct?.states ?? {}).some((s) => s.blocksSight))) {
    b.box(mat, 0.96, h * 0.97, 0.07, [0.5, h * 0.485, 0]);
    b.box("__metal", 0.05, 0.05, 0.14, [0.85, h * 0.45, 0]);
  } else if (e.ctKind === "gate" || e.ctKind === "grate" || e.ctKind === "custom") {
    origin = "bottom-left";
    const n = 7;
    for (let i = 0; i < n; i++) b.box(mat, 0.04, h, 0.04, [(i + 0.5) / n, h / 2, 0]);
    for (const y of [0.06, 0.55, 0.94]) b.box(mat, 1, 0.05, 0.05, [0.5, h * y, 0]);
  } else {
    origin = "bottom-left";
    b.box(mat, 1, h, 0.04, [0.5, h / 2, 0]);
  }
  const yaw = Math.atan2(-(e.b[1] - e.a[1]), e.b[0] - e.a[0]);
  return { b, t: [e.a[0], e.y0, e.a[1]] as V3, q: qY(yaw), origin };
}

/** Floor/ceiling connections, at the boundary height between the two cells. */
function vedgeGeometry(e: VEdgePart, k: number) {
  const b = new PartBuilder(k);
  const mat = e.material;
  switch (e.ctKind) {
    case "hatch":
      // Origin on the hinge edge, so the hatch opens by turning about its own Z axis.
      b.box(mat, 0.9, 0.05, 0.9, [0.45, 0, 0.45]);
      return { b, t: [e.x + 0.05, e.y, e.z + 0.05] as V3, q: undefined, origin: "hinge" };
    case "grate":
      for (let i = 1; i < 6; i++) {
        b.box(mat, 1, 0.04, 0.04, [0.5, 0, i / 6]);
        b.box(mat, 0.04, 0.04, 1, [i / 6, 0, 0.5]);
      }
      return { b, t: [e.x, e.y, e.z] as V3, q: undefined, origin: "cell-corner" };
    case "ladder": {
      // Against the wall the playtest climbs by (local -Z), or free-standing in the middle.
      const h = e.y - e.yLow + 0.35;
      const z = e.side ? -0.44 : 0;
      for (const x of [-0.18, 0.18]) b.box(mat, 0.05, h, 0.05, [x, h / 2, z]);
      for (let y = 0.15; y < h; y += 0.22) b.box(mat, 0.36, 0.035, 0.035, [0, y, z]);
      return { b, t: [e.x + 0.5, e.yLow, e.z + 0.5] as V3, q: qY(e.side ? YAW[e.side] : 0), origin: "lower-cell-center" };
    }
    default:
      // Pits have no geometry of their own: an empty marks the hole.
      return { b, t: [e.x + 0.5, e.y, e.z + 0.5] as V3, q: undefined, origin: "cell-center" };
  }
}

/** Same orientation as the 3D view: wall props face into the room, ceiling props hang down. */
function propRotation(p: PropPart): Quat {
  const turn = -(p.rotation * Math.PI) / 180;
  const wallYaw: Record<string, number> = { north: 0, south: Math.PI, east: -Math.PI / 2, west: Math.PI / 2 };
  if (p.mount in wallYaw) return qMul(qY(wallYaw[p.mount]!), qZ(turn));
  if (p.mount === "up") return qMul(qX(Math.PI), qY(turn));
  return qY(turn);
}

/** A rough stand-in box per prop icon. Local +Y is out of the floor/ceiling; +Z is out of a wall. */
function propPlaceholder(b: PartBuilder, p: PropPart): void {
  const onWall = p.mount !== "floor" && p.mount !== "up";
  const mat = `prop:${p.type}`;
  const size: Record<string, { floor: V3; wall: V3 }> = {
    lever: { floor: [0.16, 0.32, 0.16], wall: [0.16, 0.3, 0.12] },
    chest: { floor: [0.5, 0.36, 0.34], wall: [0.5, 0.36, 0.34] },
    button: { floor: [0.18, 0.06, 0.18], wall: [0.18, 0.18, 0.08] },
    plate: { floor: [0.6, 0.04, 0.6], wall: [0.6, 0.6, 0.04] },
    sign: { floor: [0.36, 0.67, 0.05], wall: [0.36, 0.22, 0.04] },
  };
  const [w, h, d] = (size[p.icon] ?? { floor: [0.24, 0.24, 0.24], wall: [0.24, 0.24, 0.24] })[onWall ? "wall" : "floor"] as V3;
  b.box(mat, w, h, d, onWall ? [0, 0, d / 2] : [0, h / 2, 0]);
}

function strip<T extends Record<string, unknown>>(o: T): T {
  for (const key of Object.keys(o)) if (o[key] === undefined) delete o[key];
  return o;
}

export const meshExporter: Exporter<MeshExportOptions> = {
  id: "glb",
  name: "3D mesh (.glb, for Blender and engines)",
  fileExtension: ".glb",
  optionsSchema: [
    { name: "doubleSided", type: "bool", default: false, description: "Two-sided materials (walls also show from outside the rooms)" },
    { name: "includeConnections", type: "bool", default: true, description: "Include doors, gates, hatches and ladders as separate objects" },
    { name: "includeProps", type: "bool", default: true, description: "Include props" },
    { name: "propPlaceholders", type: "bool", default: true, description: "Give props placeholder boxes (off = empty markers)" },
  ],
  defaultOptions: { doubleSided: false, includeConnections: true, includeProps: true, propPlaceholders: true },
  export(map, options) {
    const { scene, warnings } = buildGltfScene(map, options);
    return {
      files: [{ name: `${map.id}.glb`, mime: "model/gltf-binary", data: writeGlb(scene) }],
      ...(warnings.length && { warnings }),
    };
  },
};
