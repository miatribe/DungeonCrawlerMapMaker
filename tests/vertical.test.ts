import { describe, expect, it } from "vitest";
import { createMap, edgeKeyOf, run, validate, type MapDoc } from "../src/core";
import * as ops from "../src/core/ops";

const P = (x: number, y: number, z = 0) => ({ x, y, z });
const errors = (doc: MapDoc) => validate(doc).filter((p) => p.severity === "error" && p.code !== "V-START");

describe("vertical connections", () => {
  it("connects to the cell directly above", () => {
    let doc = run(createMap(), ops.paintCells([P(0, 0), P(0, 0, 1)], { autoOpen: false }));
    doc = run(doc, ops.connectVertical(P(0, 0), "up", "hatch"));
    expect(doc.edges["0,0,0:up"]).toMatchObject({ type: "hatch", state: "closed" });
    // same boundary from above
    expect(edgeKeyOf(P(0, 0, 1), "down")).toBe("0,0,0:up");
    doc = run(doc, ops.connectVertical(P(0, 0, 1), "down", null));
    expect(doc.edges["0,0,0:up"]).toBeUndefined();
  });

  it("creates the missing cell on the next level", () => {
    let doc = run(createMap(), ops.paintCells([P(0, 0)]));
    doc = run(doc, ops.connectVertical(P(0, 0), "down", "pit", { createMissing: true }));
    expect(doc.cells["0,0,-1"]).toEqual({ pos: P(0, 0, -1) });
    expect(doc.edges["0,0,-1:up"]).toMatchObject({ type: "pit" });
    expect(doc.levels.map((l) => l.z)).toEqual([-1, 0]);
    doc = run(doc, ops.connectVertical(P(0, 0), "up", "open", { createMissing: true }));
    expect(doc.cells["0,0,1"]).toEqual({ pos: P(0, 0, 1) });
    expect(doc.edges["0,0,0:up"]).toMatchObject({ type: "open" });
    expect(errors(doc)).toEqual([]);
  });

  it("stacks cells into a tall space", () => {
    let doc = run(createMap(), ops.paintCells([P(0, 0), P(0, 0, 1), P(0, 0, 2)], { autoOpen: false }));
    doc = run(doc, ops.connectVertical(P(0, 0), "up", "open"));
    doc = run(doc, ops.connectVertical(P(0, 0, 1), "up", "open"));
    expect(Object.keys(doc.edges).sort()).toEqual(["0,0,0:up", "0,0,1:up"]);
    expect(errors(doc)).toEqual([]);
  });

  it("keeps id and triggers when the type changes", () => {
    let doc = run(createMap(), ops.paintCells([P(0, 0), P(0, 0, 1)], { autoOpen: false }));
    doc = run(doc, ops.connectVertical(P(0, 0), "up", "hatch"), ops.updateEdge("0,0,0:up", { id: "trap", onUse: "x" }));
    doc = run(doc, ops.connectVertical(P(0, 0), "up", "grate"));
    expect(doc.edges["0,0,0:up"]).toMatchObject({ id: "trap", onUse: "x", type: "grate", state: "closed" });
  });
});
