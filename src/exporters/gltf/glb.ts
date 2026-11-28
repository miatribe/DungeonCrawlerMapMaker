/**
 * A small glTF 2.0 binary (.glb) writer: indexed triangle meshes, PBR base-color materials and a
 * node tree with `extras`. No textures, skins or animation. Only what the mesh exporter needs.
 */

export interface GltfMaterial {
  name: string;
  /** Linear RGBA. */
  color: [number, number, number, number];
  doubleSided: boolean;
  extras?: Record<string, unknown>;
}

export interface GltfPrimitive {
  material: number;
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}

export interface GltfMesh {
  name: string;
  primitives: GltfPrimitive[];
}

export interface GltfNode {
  name: string;
  mesh?: number;
  translation?: [number, number, number];
  /** Unit quaternion [x, y, z, w]. */
  rotation?: [number, number, number, number];
  children?: number[];
  extras?: Record<string, unknown>;
}

export interface GltfScene {
  generator: string;
  /** Indices of the scene's root nodes. */
  roots: number[];
  nodes: GltfNode[];
  meshes: GltfMesh[];
  materials: GltfMaterial[];
  extras?: Record<string, unknown>;
}

const FLOAT = 5126, UINT32 = 5125;
const ARRAY_BUFFER = 34962, ELEMENT_ARRAY_BUFFER = 34963;

export function writeGlb(scene: GltfScene): Uint8Array {
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];

  const addView = (bytes: Uint8Array, target: number): number => {
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.byteLength, target });
    chunks.push(bytes);
    byteLength += bytes.byteLength; // every view is a multiple of 4 bytes, so offsets stay aligned
    return bufferViews.length - 1;
  };
  const floats = (data: number[], size: number, type: string, bounds: boolean): number => {
    const arr = new Float32Array(data);
    const view = addView(new Uint8Array(arr.buffer), ARRAY_BUFFER);
    const acc: Record<string, unknown> = { bufferView: view, componentType: FLOAT, count: data.length / size, type };
    if (bounds) {
      const min = Array<number>(size).fill(Infinity), max = Array<number>(size).fill(-Infinity);
      for (let i = 0; i < arr.length; i++) {
        const c = i % size;
        if (arr[i]! < min[c]!) min[c] = arr[i]!;
        if (arr[i]! > max[c]!) max[c] = arr[i]!;
      }
      acc.min = min;
      acc.max = max;
    }
    accessors.push(acc);
    return accessors.length - 1;
  };
  const indices = (data: number[]): number => {
    const view = addView(new Uint8Array(new Uint32Array(data).buffer), ELEMENT_ARRAY_BUFFER);
    accessors.push({ bufferView: view, componentType: UINT32, count: data.length, type: "SCALAR" });
    return accessors.length - 1;
  };

  const meshes = scene.meshes.map((m) => ({
    name: m.name,
    primitives: m.primitives.map((p) => ({
      attributes: {
        POSITION: floats(p.positions, 3, "VEC3", true),
        NORMAL: floats(p.normals, 3, "VEC3", false),
        TEXCOORD_0: floats(p.uvs, 2, "VEC2", false),
      },
      indices: indices(p.indices),
      material: p.material,
      mode: 4,
    })),
  }));

  const json: Record<string, unknown> = {
    asset: { version: "2.0", generator: scene.generator },
    scene: 0,
    scenes: [{ nodes: scene.roots, ...(scene.extras && { extras: scene.extras }) }],
    nodes: scene.nodes.map((n) => strip({ ...n, children: n.children?.length ? n.children : undefined })),
    meshes,
    materials: scene.materials.map((m) => strip({
      name: m.name,
      pbrMetallicRoughness: { baseColorFactor: m.color, metallicFactor: 0, roughnessFactor: 1 },
      doubleSided: m.doubleSided || undefined,
      extras: m.extras,
    })),
    accessors,
    bufferViews,
    buffers: [{ byteLength }],
  };
  if (!meshes.length) {
    delete json.meshes; delete json.accessors; delete json.bufferViews; delete json.buffers;
  }
  if (!scene.materials.length) delete json.materials;

  const jsonBytes = pad(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const bin = pad(concat(chunks, byteLength), 0);
  const total = 12 + 8 + jsonBytes.byteLength + (byteLength ? 8 + bin.byteLength : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // "glTF"
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.byteLength, true);
  dv.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.set(jsonBytes, 20);
  if (byteLength) {
    const o = 20 + jsonBytes.byteLength;
    dv.setUint32(o, bin.byteLength, true);
    dv.setUint32(o + 4, 0x004e4942, true); // "BIN\0"
    out.set(bin, o + 8);
  }
  return out;
}

/** Read a .glb back into its JSON and binary chunks (for tests and tooling). */
export function readGlb(bytes: Uint8Array): { json: any; bin: Uint8Array } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a glb file");
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen)));
  const o = 20 + jsonLen;
  const bin = o < bytes.byteLength ? bytes.subarray(o + 8, o + 8 + dv.getUint32(o, true)) : new Uint8Array();
  return { json, bin };
}

function strip<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

function concat(chunks: Uint8Array[], length: number): Uint8Array {
  const out = new Uint8Array(length);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}

function pad(bytes: Uint8Array, fill: number): Uint8Array {
  const n = (4 - (bytes.byteLength % 4)) % 4;
  if (!n) return bytes;
  const out = new Uint8Array(bytes.byteLength + n).fill(fill);
  out.set(bytes);
  return out;
}
