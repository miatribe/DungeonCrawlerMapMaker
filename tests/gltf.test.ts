import { describe, expect, it } from "vitest";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createMap, resolve, run } from "../src/core";
import * as ops from "../src/core/ops";
import type { MapDoc } from "../src/core/model";
import { listExporters, runExport } from "../src/exporters";
import { hexToLinear } from "../src/exporters/gltf";
import { readGlb } from "../src/exporters/gltf/glb";
import { propPose } from "../src/render/mesh/buildMesh";
import { basics, traps } from "./fixtures/examples";
import { crypt, keep, threeRooms, tower } from "./fixtures/maps";

const P = (x: number, y: number, z = 0) => ({ x, y, z });

function exportGlb(doc: MapDoc, options = {}) {
  const r = runExport("glb", doc, options);
  if (!r.ok) throw new Error(JSON.stringify(r.problems, null, 2));
  const file = r.result.files[0]!;
  return { file, ...readGlb(file.data as Uint8Array) };
}

/** An accessor's values as plain numbers. */
function read(json: any, bin: Uint8Array, i: number): number[] {
  const a = json.accessors[i], v = json.bufferViews[a.bufferView];
  const bytes = bin.slice(v.byteOffset, v.byteOffset + v.byteLength);
  return [...(a.componentType === 5126 ? new Float32Array(bytes.buffer) : new Uint32Array(bytes.buffer))];
}

const node = (json: any, name: string) => json.nodes.find((n: any) => n.name === name);
const childNames = (json: any, name: string) => (node(json, name)?.children ?? []).map((i: number) => json.nodes[i].name);

const ALL = { threeRooms, tower, keep, crypt, basics, traps };

describe("glTF mesh exporter", () => {
  it("is registered and writes a valid .glb container", () => {
    expect(listExporters().map((e) => e.id)).toContain("glb");
    const { file, json } = exportGlb(threeRooms());
    expect(file).toMatchObject({ name: "three-rooms.glb", mime: "model/gltf-binary" });
    const bytes = file.data as Uint8Array;
    const dv = new DataView(bytes.buffer, bytes.byteOffset);
    expect(dv.getUint32(4, true)).toBe(2);
    expect(dv.getUint32(8, true)).toBe(bytes.byteLength);
    expect(bytes.byteLength % 4).toBe(0);
    expect(json.asset.version).toBe("2.0");
  });

  it("every accessor and index is in range, and bounds are right", () => {
    for (const [name, make] of Object.entries(ALL)) {
      const { json, bin } = exportGlb(make());
      for (const v of json.bufferViews) {
        expect(v.byteOffset % 4, name).toBe(0);
        expect(v.byteOffset + v.byteLength, name).toBeLessThanOrEqual(bin.byteLength);
      }
      for (const m of json.meshes) {
        for (const p of m.primitives) {
          const count = json.accessors[p.attributes.POSITION].count;
          for (const k of ["NORMAL", "TEXCOORD_0"]) expect(json.accessors[p.attributes[k]].count, name).toBe(count);
          const idx = read(json, bin, p.indices);
          expect(idx.length % 3, name).toBe(0);
          expect(Math.max(...idx), name).toBeLessThan(count);
          expect(p.material, name).toBeLessThan(json.materials.length);
          const pos = read(json, bin, p.attributes.POSITION);
          const acc = json.accessors[p.attributes.POSITION];
          for (let c = 0; c < 3; c++) {
            const axis = pos.filter((_, i) => i % 3 === c);
            expect(Math.min(...axis), name).toBeCloseTo(acc.min[c], 5);
            expect(Math.max(...axis), name).toBeCloseTo(acc.max[c], 5);
          }
        }
      }
    }
  });

  it("triangles wind counter-clockwise, matching their normals", () => {
    for (const make of Object.values(ALL)) {
      const { json, bin } = exportGlb(make());
      for (const m of json.meshes) for (const p of m.primitives) {
        const pos = read(json, bin, p.attributes.POSITION), nrm = read(json, bin, p.attributes.NORMAL), idx = read(json, bin, p.indices);
        for (let t = 0; t < idx.length; t += 3) {
          const [a, b, c] = [idx[t]!, idx[t + 1]!, idx[t + 2]!].map((i) => [pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!]);
          const u = [b![0]! - a![0]!, b![1]! - a![1]!, b![2]! - a![2]!], v = [c![0]! - a![0]!, c![1]! - a![1]!, c![2]! - a![2]!];
          const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
          const i0 = idx[t]! * 3;
          expect(n[0]! * nrm[i0]! + n[1]! * nrm[i0 + 1]! + n[2]! * nrm[i0 + 2]!, m.name).toBeGreaterThan(0);
        }
      }
    }
  });

  it("lays out levels, connections, props and the start as named nodes with grid data", () => {
    const { json } = exportGlb(threeRooms());
    const root = json.nodes[json.scenes[0].nodes[0]];
    expect(root.name).toBe("Three Rooms");
    expect(root.extras.dcmm).toMatchObject({ mapId: "three-rooms", cellSize: 1, levelHeight: 1 });
    expect(childNames(json, "Three Rooms")).toEqual(["Level_0", "Connections", "Props", "PlayerStart"]);
    expect(childNames(json, "Connections").sort()).toEqual(["Door_door", "Gate_gate"]);
    expect(childNames(json, "Props").sort()).toEqual(["Prop_chest", "Prop_lever1", "Prop_lever2"]);
    const gate = node(json, "Gate_gate");
    expect(gate.translation).toEqual([4, 0, 2]); // east side of cell (3,2): x = 4, from z = 2
    expect(gate.extras.dcmm).toMatchObject({ kind: "connection", key: "3,2,0:east", id: "gate", connectionKind: "gate", state: "closed" });
    expect(node(json, "PlayerStart").translation).toEqual([1.5, 0, 2.5]);
  });

  it("puts each level on its own node, origin on its floor", () => {
    const { json, bin } = exportGlb(tower());
    const levels = childNames(json, json.nodes[json.scenes[0].nodes[0]].name).filter((n: string) => n.startsWith("Level_"));
    expect(levels.length).toBeGreaterThan(1);
    for (const name of levels) {
      const n = node(json, name);
      expect(n.translation[1]).toBe(n.extras.dcmm.z);
      const pos = read(json, bin, json.meshes[n.mesh].primitives[0].attributes.POSITION);
      const ys = pos.filter((_, i) => i % 3 === 1);
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...ys)).toBeLessThanOrEqual(1);
    }
  });

  it("uses world units: cellSize scales X/Z, levelHeight scales Y", () => {
    const doc = run(run(createMap(), ops.paintCells([P(0, 0, 0), P(1, 0, 0), P(0, 0, 1)])), ops.setMapMeta({ cellSize: 2, levelHeight: 3 }));
    const started = run(doc, ops.setStart({ cell: P(0, 0, 0), facing: "east" }));
    const { json, bin } = exportGlb(started);
    const box = (name: string) => {
      const n = node(json, name);
      const acc = json.meshes[n.mesh].primitives.map((p: any) => json.accessors[p.attributes.POSITION]);
      const min = [0, 1, 2].map((c) => Math.min(...acc.map((a: any) => a.min[c])) + n.translation[c]);
      const max = [0, 1, 2].map((c) => Math.max(...acc.map((a: any) => a.max[c])) + n.translation[c]);
      return { min, max };
    };
    expect(box("Level_0")).toEqual({ min: [0, 0, 0], max: [4, 3, 2] });
    expect(box("Level_1")).toEqual({ min: [0, 3, 0], max: [2, 6, 2] });
    expect(bin.byteLength).toBeGreaterThan(0);
    expect(node(json, "PlayerStart").translation).toEqual([1, 0, 1]);
  });

  it("places props where the 3D view does", () => {
    const doc = basics();
    const map = resolve(doc);
    const { json } = exportGlb(doc);
    for (const p of map.props) {
      const n = node(json, `Prop_${p.id}`);
      const { pos } = propPose(p, map.levelHeight / map.cellSize);
      n.translation.forEach((v: number, i: number) => expect(v).toBeCloseTo(pos[i]! * map.cellSize, 5));
      expect(n.mesh).toBeDefined();
    }
  });

  it("options leave out props, connections or prop geometry, and set two-sided materials", () => {
    expect(childNames(exportGlb(threeRooms(), { includeProps: false }).json, "Three Rooms")).not.toContain("Props");
    expect(childNames(exportGlb(threeRooms(), { includeConnections: false }).json, "Three Rooms")).not.toContain("Connections");
    const empties = exportGlb(threeRooms(), { propPlaceholders: false }).json;
    expect(node(empties, "Prop_chest").mesh).toBeUndefined();
    expect(exportGlb(threeRooms()).json.materials.every((m: any) => !m.doubleSided)).toBe(true);
    expect(exportGlb(threeRooms(), { doubleSided: true }).json.materials.every((m: any) => m.doubleSided)).toBe(true);
  });

  it("names materials by id with linear base colors", () => {
    const { json } = exportGlb(threeRooms());
    const stone = json.materials.find((m: any) => m.name === "stone");
    expect(stone.extras.dcmm.materialId).toBe("stone");
    expect(hexToLinear("#ffffff")).toEqual([1, 1, 1, 1]);
    expect(hexToLinear("#000")).toEqual([0, 0, 0, 1]);
    expect(hexToLinear("#808080")[0]).toBeCloseTo(0.2159, 3);
  });

  it("loads in three.js's GLTFLoader", async () => {
    const { file } = exportGlb(basics());
    const bytes = file.data as Uint8Array;
    const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, "");
    const names: string[] = [];
    gltf.scene.traverse((o) => names.push(o.name));
    expect(names).toContain("Level_0");
    expect(names).toContain("Hatch_hatch");
    expect(gltf.scene.getObjectByName("Prop_chest")?.userData.dcmm).toMatchObject({ kind: "prop", type: "chest" });
  });
});
