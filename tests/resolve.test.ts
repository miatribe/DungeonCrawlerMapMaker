import { describe, expect, it } from "vitest";
import { resolve } from "../src/core";
import { threeRooms, tower } from "./fixtures/maps";

describe("resolve", () => {
  it("fills default surfaces", () => {
    const r = resolve(tower());
    const upper = r.cellAt({ x: 4, y: 1, z: 1 })!;
    expect(upper.surfaces).toEqual({ north: "stone", east: "stone", south: "stone", west: "stone", up: "ceiling", down: "wood" });
    expect(r.levelHeight).toBe(1);
  });

  it("looks edges up from either side", () => {
    const r = resolve(threeRooms());
    expect(r.edgeAt({ x: 4, y: 2, z: 0 }, "west")?.id).toBe("gate");
    expect(r.edgeById("door")?.to).toEqual({ x: 6, y: 4, z: 0 });
    const t = resolve(tower());
    expect(t.edgeAt({ x: 3, y: 1, z: 1 }, "down")?.type).toBe("ladder");
    expect(t.edgeAt({ x: 4, y: 2, z: 0 }, "up")?.type).toBe("pit");
    expect(t.edgesOf({ x: 3, y: 1, z: 0 }).map((e) => e.dir).sort()).toEqual(["up", "west"]);
  });

  it("is deterministic regardless of insertion order", () => {
    const a = threeRooms();
    const b = { ...a, cells: Object.fromEntries(Object.entries(a.cells).reverse()) };
    const strip = (r: ReturnType<typeof resolve>) => JSON.stringify({ c: r.cells, e: r.edges });
    expect(strip(resolve(b))).toBe(strip(resolve(a)));
  });
});
