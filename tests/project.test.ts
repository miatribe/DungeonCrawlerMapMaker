import { describe, expect, it } from "vitest";
import { loadProject, migrate, saveProject, stringifyProject } from "../src/core";
import { threeRooms, tower } from "./fixtures/maps";

describe("project files", () => {
  it("round-trips through save and load", () => {
    for (const doc of [threeRooms(), tower()]) {
      const text = stringifyProject(saveProject(doc, { editor: { view: { level: 1 } } }));
      const loaded = loadProject(text);
      if (!loaded.ok) throw new Error(JSON.stringify(loaded.problems));
      expect(loaded.problems).toEqual([]);
      expect(loaded.doc).toEqual(doc);
      expect(loaded.editor.view?.level).toBe(1);
      // saving again is stable
      expect(stringifyProject(saveProject(loaded.doc, { editor: loaded.editor }))).toBe(text);
    }
  });

  it("rejects non-projects, bad JSON and newer formats", () => {
    expect(loadProject("{").ok).toBe(false);
    expect(loadProject({ format: "something" }).ok).toBe(false);
    const newer = { ...saveProject(threeRooms()), formatVersion: 99 };
    const r = loadProject(newer);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems[0]!.message).toMatch(/newer DCMM/);
  });

  it("reports schema errors with paths", () => {
    const file = structuredClone(saveProject(threeRooms())) as any;
    file.map.cells[0].pos.x = 1.5;
    const r = loadProject(file);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems[0]!.message).toMatch(/^map\.cells\.0\.pos\.x/);
  });

  it("drops duplicates", () => {
    const file = structuredClone(saveProject(threeRooms())) as any;
    file.map.cells.push(structuredClone(file.map.cells[0]));
    const r = loadProject(file);
    if (!r.ok) throw new Error("load failed");
    expect(r.problems.map((p) => p.code)).toEqual(["V-DUPID"]);
  });

  it("upgrades format 2 files: a prop's facing becomes its rotation", () => {
    const file = structuredClone(saveProject(threeRooms())) as any;
    file.formatVersion = 2;
    const [a, b, c] = file.map.props;
    a.facing = "west"; b.facing = "south"; c.facing = "east";
    const r = loadProject(file);
    if (!r.ok) throw new Error(JSON.stringify(r.problems));
    expect(r.migratedFrom).toBe(2);
    expect([a.id, b.id, c.id].map((id) => r.doc.props[id]!.rotation)).toEqual([90, undefined, 270]);
    expect(Object.values(r.doc.props).some((p) => "facing" in p)).toBe(false);
  });

  it("upgrades format 1 files: heights, ramps, stairs and cross-level edges are dropped", () => {
    const file = structuredClone(saveProject(threeRooms())) as any;
    file.formatVersion = 1;
    Object.assign(file.map, { stepsPerLevel: 4, stepHeight: 0.75, rules: { maxStep: 1 } });
    delete file.map.levelHeight;
    Object.assign(file.map.cells[0], { floor: 1, ceiling: 8, shape: { kind: "stairs", rise: 4, toward: "east", treads: 4 } });
    const edges = file.map.edges.length;
    file.map.edges.push({ from: { x: 1, y: 1, z: 0 }, dir: "east", toZ: 1, type: "opening", state: "open" });
    const r = loadProject(file);
    if (!r.ok) throw new Error(JSON.stringify(r.problems));
    expect(r.migratedFrom).toBe(1);
    expect(r.doc.levelHeight).toBe(3);
    expect("stepsPerLevel" in r.doc || "rules" in r.doc).toBe(false);
    expect(Object.values(r.doc.cells).some((c) => "floor" in c || "ceiling" in c || "shape" in c)).toBe(false);
    expect(Object.keys(r.doc.edges)).toHaveLength(edges);
  });

  it("migrate applies steps in order", () => {
    const steps = { 1: (r: any) => ({ ...r, formatVersion: 2, a: 1 }), 2: (r: any) => ({ ...r, formatVersion: 3, b: r.a + 1 }) };
    expect(migrate({ formatVersion: 1 }, steps, 3)).toEqual({ ok: true, raw: { formatVersion: 3, a: 1, b: 2 }, migratedFrom: 1 });
    expect(migrate({ formatVersion: 1 }, {}, 2)).toMatchObject({ ok: false, reason: "invalid" });
  });
});
