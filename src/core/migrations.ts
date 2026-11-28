/**
 * Project file migrations. Each entry upgrades a raw (unvalidated) project object from
 * version N to N+1. Add-only changes don't need a migration, only breaking ones do.
 */
import { FORMAT_VERSION } from "./schema";

type Raw = Record<string, any>;

export const MIGRATIONS: Record<number, (raw: Raw) => Raw> = {
  // 1 → 2: every cell is one full level tall. Per-cell floor/ceiling heights, ramps and
  // stairs are gone, and so are cross-level edges (toZ). Edges that relied on them are dropped.
  1: (raw) => {
    const map = { ...(raw.map ?? {}) };
    const spl = typeof map.stepsPerLevel === "number" ? map.stepsPerLevel : 4;
    const step = typeof map.stepHeight === "number" ? map.stepHeight : 1 / spl;
    map.levelHeight = spl * step;
    delete map.stepsPerLevel;
    delete map.stepHeight;
    delete map.rules;
    if (Array.isArray(map.cells)) {
      map.cells = map.cells.map((c: Raw) => {
        const { floor: _f, ceiling: _c, shape: _s, ...rest } = c;
        return rest;
      });
    }
    if (Array.isArray(map.edges)) map.edges = map.edges.filter((e: Raw) => e.toZ === undefined);
    return { ...raw, formatVersion: 2, map };
  },
  // 2 → 3: a prop's `facing` becomes `rotation` about its surface's normal, in degrees.
  // A floor prop at rotation 0 faces south, and rotation turns it clockwise seen from above.
  2: (raw) => {
    const map = { ...(raw.map ?? {}) };
    const deg: Record<string, number> = { south: 0, west: 90, north: 180, east: 270 };
    if (Array.isArray(map.props)) {
      map.props = map.props.map((p: Raw) => {
        const { facing, ...rest } = p;
        return deg[facing] ? { ...rest, rotation: deg[facing] } : rest;
      });
    }
    return { ...raw, formatVersion: 3, map };
  },
};

export type MigrationResult =
  | { ok: true; raw: Raw; migratedFrom?: number }
  | { ok: false; reason: "newer" | "invalid"; message: string };

export function migrate(raw: Raw, migrations = MIGRATIONS, current = FORMAT_VERSION): MigrationResult {
  const v = raw.formatVersion;
  if (!Number.isInteger(v) || v < 1) return { ok: false, reason: "invalid", message: `formatVersion must be a positive integer (got ${JSON.stringify(v)})` };
  if (v > current) return { ok: false, reason: "newer", message: `This file was saved by a newer DCMM (format ${v}; this version reads up to ${current})` };
  let out = raw;
  for (let n = v; n < current; n++) {
    const step = migrations[n];
    if (!step) return { ok: false, reason: "invalid", message: `No migration from format ${n} to ${n + 1}` };
    out = step(out);
  }
  return v === current ? { ok: true, raw: out } : { ok: true, raw: out, migratedFrom: v };
}
