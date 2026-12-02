// Nonogram solver: exact line solving by placement tables, cell probing,
// then deterministic depth-first search that branches over whole-line
// placements. Pure Node builtins, no clock reads, no randomness, no network.
// Every budget is counted in work units (line solves / search nodes), so two
// runs always write the same bytes.
//
// Input:  $MAKEFUN_INPUT_DIR/<id>/puzzle.txt  (default /input)
// Output: $MAKEFUN_OUTPUT_DIR/<id>/solution.txt (default /output)
// puzzle.txt: "<width> <height>", then one clue line per row (top to bottom),
// then one per column (left to right); an empty clue is "0".
// solution.txt: one line per row, '#' filled and '.' empty.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNK = 0;
const FIL = 1;
const EMP = 2;

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------

function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => {
    const t = l.trim();
    return t === '0' || t === '' ? [] : t.split(/\s+/).map(Number);
  };
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

function lineClue(cells) {
  const out = [];
  let run = 0;
  for (const c of cells) {
    if (c === FIL) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function verifyGrid(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  for (let y = 0; y < H; y++) {
    if (!sameClue(lineClue(grid.subarray(y * W, (y + 1) * W)), puzzle.rows[y])) return false;
  }
  const col = new Int8Array(H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
    if (!sameClue(lineClue(col), puzzle.cols[x])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Exact line solver
//
// For one line and its clue, build two reachability tables:
//   pre[j][i]  -- the first j blocks fit inside cells [0, i)
//   suf[j][i]  -- blocks j..k-1 fit inside cells [i, L)
// A cell can be empty when some split (j blocks before it, the rest after)
// works; it can be filled when some block can be placed covering it with a
// fitting prefix before and suffix after. Cells forced one way in every
// placement are written to `out`. Returns false when no placement fits.
// The same tables also count placements (capped) and enumerate them.
// Scratch buffers are reused across calls: nothing is allocated here.
// ---------------------------------------------------------------------------

class LineWorker {
  constructor(maxLen, maxBlocks) {
    this.pre = new Uint8Array((maxBlocks + 1) * (maxLen + 1));
    this.suf = new Uint8Array((maxBlocks + 1) * (maxLen + 1));
    this.cnt = new Int32Array((maxBlocks + 1) * (maxLen + 1));
    this.empPref = new Int32Array(maxLen + 1);
    this.filPref = new Int32Array(maxLen + 1);
    this.canEmpty = new Uint8Array(maxLen);
    this.diff = new Int32Array(maxLen + 1);
  }

  prefixSums(cells, L) {
    const empPref = this.empPref;
    const filPref = this.filPref;
    empPref[0] = 0;
    filPref[0] = 0;
    for (let i = 0; i < L; i++) {
      empPref[i + 1] = empPref[i] + (cells[i] === EMP ? 1 : 0);
      filPref[i + 1] = filPref[i] + (cells[i] === FIL ? 1 : 0);
    }
  }

  solve(cells, L, clue, out) {
    const k = clue.length;
    const W = L + 1;
    const pre = this.pre;
    const suf = this.suf;
    this.prefixSums(cells, L);
    const empPref = this.empPref;
    const filPref = this.filPref;
    const noEmp = (a, b) => empPref[b] - empPref[a] === 0;
    const noFil = (a, b) => filPref[b] - filPref[a] === 0;

    // Prefix table: pre[j][i], first j blocks inside [0, i).
    for (let i = 0; i <= L; i++) pre[i] = noFil(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W;
      const prev = (j - 1) * W;
      pre[base] = 0;
      for (let i = 1; i <= L; i++) {
        let ok = 0;
        if (cells[i - 1] !== FIL && pre[base + i - 1]) {
          ok = 1; // cell i-1 stays empty
        } else {
          const s = i - len; // block j-1 ends exactly at i
          if (s >= 0 && noEmp(s, i)) {
            if (j === 1) ok = pre[s] ? 1 : 0;
            else if (s >= 1 && cells[s - 1] !== FIL && pre[prev + s - 1]) ok = 1;
          }
        }
        pre[base + i] = ok;
      }
    }
    if (!pre[k * W + L]) return false;

    // Suffix table: suf[j][i], blocks j..k-1 inside [i, L).
    for (let i = 0; i <= L; i++) suf[k * W + i] = noFil(i, L) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * W;
      const next = (j + 1) * W;
      suf[base + L] = 0;
      for (let i = L - 1; i >= 0; i--) {
        let ok = 0;
        if (cells[i] !== FIL && suf[base + i + 1]) {
          ok = 1; // cell i stays empty
        } else {
          const e = i + len; // block j starts exactly at i
          if (e <= L && noEmp(i, e)) {
            if (j === k - 1) ok = suf[k * W + e] ? 1 : 0;
            else if (e < L && cells[e] !== FIL && suf[next + e + 1]) ok = 1;
          }
        }
        suf[base + i] = ok;
      }
    }

    // Which cells may be empty: some split leaves this cell uncovered.
    const canEmpty = this.canEmpty;
    for (let c = 0; c < L; c++) {
      if (cells[c] === FIL) {
        canEmpty[c] = 0;
        continue;
      }
      let e = 0;
      for (let j = 0; j <= k; j++) {
        if (pre[j * W + c] && suf[j * W + c + 1]) {
          e = 1;
          break;
        }
      }
      canEmpty[c] = e;
    }

    // Which cells may be filled: some block placement covers them.
    const diff = this.diff;
    diff.fill(0, 0, L + 1);
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      const prev = j * W;
      const next = (j + 1) * W;
      for (let s = 0; s + len <= L; s++) {
        if (!noEmp(s, s + len)) continue;
        let left;
        if (j === 0) left = pre[s] === 1;
        else left = s >= 1 && cells[s - 1] !== FIL && pre[prev + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        let right;
        if (j === k - 1) right = suf[k * W + e] === 1;
        else right = e < L && cells[e] !== FIL && suf[next + e + 1] === 1;
        if (!right) continue;
        diff[s]++;
        diff[e]--;
      }
    }

    let run = 0;
    for (let c = 0; c < L; c++) {
      run += diff[c];
      const f = run > 0;
      const e = canEmpty[c] === 1;
      if (!f && !e) return false;
      if (cells[c] === FIL) {
        if (!f) return false;
        out[c] = FIL;
      } else if (cells[c] === EMP) {
        if (!e) return false;
        out[c] = EMP;
      } else {
        out[c] = f && e ? UNK : f ? FIL : EMP;
      }
    }
    return true;
  }

  // Number of placements of `clue` consistent with `cells`, capped at `cap`.
  countPlacements(cells, L, clue, cap) {
    const k = clue.length;
    const W = L + 1;
    const cnt = this.cnt;
    this.prefixSums(cells, L);
    const empPref = this.empPref;
    const filPref = this.filPref;
    const noEmp = (a, b) => empPref[b] - empPref[a] === 0;
    const noFil = (a, b) => filPref[b] - filPref[a] === 0;
    for (let i = 0; i <= L; i++) cnt[i] = noFil(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W;
      const prev = (j - 1) * W;
      cnt[base] = 0;
      for (let i = 1; i <= L; i++) {
        let v = cells[i - 1] !== FIL ? cnt[base + i - 1] : 0;
        const s = i - len;
        if (s >= 0 && noEmp(s, i)) {
          if (j === 1) v += cnt[s];
          else if (s >= 1 && cells[s - 1] !== FIL) v += cnt[prev + s - 1];
        }
        cnt[base + i] = v >= cap ? cap : v;
      }
    }
    return cnt[k * W + L];
  }

  // All placements (up to `cap`) of `clue` consistent with `cells`.
  // A placement is a list of [start, length] pairs, in block order.
  enumPlacements(cells, L, clue, cap) {
    const k = clue.length;
    this.prefixSums(cells, L);
    const empPref = this.empPref;
    const noEmp = (a, b) => empPref[b] - empPref[a] === 0;
    const out = [];
    const chosen = [];
    const rec = (j, pos) => {
      if (out.length >= cap) return;
      if (j === k) {
        for (let i = pos; i < L; i++) if (cells[i] === FIL) return;
        out.push(chosen.map((p) => [p[0], p[1]]));
        return;
      }
      const len = clue[j];
      for (let s = pos; s + len <= L; s++) {
        let blocked = false;
        for (let i = pos; i < s; i++) {
          if (cells[i] === FIL) {
            blocked = true;
            break;
          }
        }
        if (blocked) break; // any later start keeps this filled cell uncovered
        if (!noEmp(s, s + len)) continue;
        if (j > 0 && cells[s - 1] === FIL) continue; // separator must stay empty
        chosen.push([s, len]);
        rec(j + 1, s + len + 1);
        chosen.pop();
        if (out.length >= cap) return;
      }
    };
    rec(0, 0);
    return out;
  }
}

// ---------------------------------------------------------------------------
// Propagation to a fixed point, over dirty rows / columns.
// Returns 'solved' | 'stuck' | 'contradiction'. ctx.work counts line solves;
// passing ctx.budget stops with 'stuck' and sets ctx.overBudget.
// `trail`, when given, collects the indices of cells changed in this call.
// ---------------------------------------------------------------------------

function propagateOn(ctx, grid, dirtyRows, dirtyCols, trail) {
  const { puzzle, W, H, worker } = ctx;
  let changed = true;
  while (changed) {
    changed = false;
    for (let y = 0; y < H; y++) {
      if (!dirtyRows[y]) continue;
      dirtyRows[y] = 0;
      const base = y * W;
      let unk = 0;
      for (let x = 0; x < W; x++) if (grid[base + x] === UNK) unk++;
      if (unk === 0) continue;
      if (++ctx.work > ctx.budget) {
        ctx.overBudget = true;
        return 'stuck';
      }
      const row = grid.subarray(base, base + W);
      if (!worker.solve(row, W, puzzle.rows[y], ctx.rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (ctx.rowOut[x] !== row[x]) {
          grid[base + x] = ctx.rowOut[x];
          if (trail) trail.push(base + x);
          dirtyCols[x] = 1;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!dirtyCols[x]) continue;
      dirtyCols[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNK) unk++;
      if (unk === 0) continue;
      if (++ctx.work > ctx.budget) {
        ctx.overBudget = true;
        return 'stuck';
      }
      for (let y = 0; y < H; y++) ctx.colBuf[y] = grid[y * W + x];
      if (!worker.solve(ctx.colBuf, H, puzzle.cols[x], ctx.colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (ctx.colOut[y] !== ctx.colBuf[y]) {
          grid[y * W + x] = ctx.colOut[y];
          if (trail) trail.push(y * W + x);
          dirtyRows[y] = 1;
          changed = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNK) return 'stuck';
  return verifyGrid(puzzle, grid) ? 'solved' : 'contradiction';
}

function allDirty(ctx) {
  return {
    rows: new Uint8Array(ctx.H).fill(1),
    cols: new Uint8Array(ctx.W).fill(1),
  };
}

function seededDirty(ctx, cell) {
  const rows = new Uint8Array(ctx.H);
  const cols = new Uint8Array(ctx.W);
  rows[(cell / ctx.W) | 0] = 1;
  cols[cell % ctx.W] = 1;
  return { rows, cols };
}

// ---------------------------------------------------------------------------
// Probing: try each unknown cell both ways. A value that contradicts is
// ruled out; cells both trials agree on are forced (compared only over the
// cells the trials actually changed, via their trails). Repeats until a
// full pass moves nothing. Returns the status of ctx.grid.
// ---------------------------------------------------------------------------

function probeAll(ctx) {
  const { W } = ctx;
  let d = allDirty(ctx);
  let status = propagateOn(ctx, ctx.grid, d.rows, d.cols, null);
  if (status !== 'stuck') return status;
  for (let pass = 0; pass < 60; pass++) {
    let moved = false;
    for (let cell = 0; cell < ctx.grid.length; cell++) {
      if (ctx.grid[cell] !== UNK) continue;
      if (ctx.overBudget || ctx.work > ctx.probeBudget) return 'stuck';

      const gA = ctx.grid.slice();
      gA[cell] = FIL;
      const dA = seededDirty(ctx, cell);
      const trailA = [];
      const sA = propagateOn(ctx, gA, dA.rows, dA.cols, trailA);
      if (sA === 'solved') {
        ctx.grid.set(gA);
        return 'solved';
      }
      if (ctx.overBudget || ctx.work > ctx.probeBudget) return 'stuck';

      const gB = ctx.grid.slice();
      gB[cell] = EMP;
      const dB = seededDirty(ctx, cell);
      const trailB = [];
      const sB = propagateOn(ctx, gB, dB.rows, dB.cols, trailB);
      if (sB === 'solved') {
        ctx.grid.set(gB);
        return 'solved';
      }
      if (ctx.overBudget || ctx.work > ctx.probeBudget) return 'stuck';

      if (sA === 'contradiction' && sB === 'contradiction') return 'contradiction';
      if (sA === 'contradiction' || sB === 'contradiction') {
        // One value impossible: keep the other, propagate the main grid.
        ctx.grid[cell] = sA === 'contradiction' ? EMP : FIL;
        const dd = seededDirty(ctx, cell);
        const st = propagateOn(ctx, ctx.grid, dd.rows, dd.cols, null);
        if (st !== 'stuck') return st;
        moved = true;
        continue;
      }
      // Both trials stall: cells they agree on are forced.
      let agreed = false;
      for (const i of trailA) {
        if (ctx.grid[i] === UNK && gB[i] !== UNK && gB[i] === gA[i]) {
          ctx.grid[i] = gA[i];
          agreed = true;
        }
      }
      if (agreed) {
        const dd = allDirty(ctx);
        const st = propagateOn(ctx, ctx.grid, dd.rows, dd.cols, null);
        if (st !== 'stuck') return st;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return 'stuck';
}

// ---------------------------------------------------------------------------
// Depth-first search. At each node, branch over the placements of the line
// (row or column) with the fewest consistent placements; when every line
// has too many placements, branch on one cell of the most constrained line
// instead. Branch order is fixed, budgets are node-counted, never clocked.
// ---------------------------------------------------------------------------

const PLACEMENT_CAP = 12;

function pickLine(ctx) {
  const { W, H, grid, worker, puzzle } = ctx;
  let bestKind = -1; // 0 row, 1 col
  let bestIdx = -1;
  let bestUnk = Infinity;
  let bestLine = null;
  for (let y = 0; y < H; y++) {
    let n = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNK) n++;
    if (n > 0 && n < bestUnk) {
      bestUnk = n;
      bestKind = 0;
      bestIdx = y;
      bestLine = grid.subarray(y * W, (y + 1) * W);
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNK) n++;
    if (n > 0 && n < bestUnk) {
      bestUnk = n;
      bestKind = 1;
      bestIdx = x;
      bestLine = null; // copied below
    }
  }
  if (bestKind < 0) return null;
  if (bestKind === 1) {
    for (let y = 0; y < H; y++) ctx.colBuf[y] = grid[y * W + bestIdx];
    bestLine = ctx.colBuf;
  }
  const L = bestKind === 0 ? W : H;
  const clue = bestKind === 0 ? puzzle.rows[bestIdx] : puzzle.cols[bestIdx];
  const count = worker.countPlacements(bestLine, L, clue, PLACEMENT_CAP + 1);
  return { kind: bestKind, idx: bestIdx, count, unk: bestUnk };
}

function applyPlacement(ctx, grid, pick, placement) {
  const { W } = ctx;
  const cover = new Uint8Array(pick.kind === 0 ? W : ctx.H);
  for (const [s, len] of placement) {
    for (let i = s; i < s + len; i++) cover[i] = 1;
  }
  const changed = [];
  if (pick.kind === 0) {
    const base = pick.idx * W;
    for (let x = 0; x < W; x++) {
      const v = cover[x] ? FIL : EMP;
      if (grid[base + x] === UNK) {
        grid[base + x] = v;
        changed.push(base + x);
      }
    }
  } else {
    for (let y = 0; y < ctx.H; y++) {
      const v = cover[y] ? FIL : EMP;
      if (grid[y * W + pick.idx] === UNK) {
        grid[y * W + pick.idx] = v;
        changed.push(y * W + pick.idx);
      }
    }
  }
  return changed;
}

function dirtyFromChanged(ctx, pick, changed) {
  const rows = new Uint8Array(ctx.H);
  const cols = new Uint8Array(ctx.W);
  if (pick.kind === 0) {
    for (const c of changed) cols[c % ctx.W] = 1;
  } else {
    for (const c of changed) rows[(c / ctx.W) | 0] = 1;
  }
  return { rows, cols };
}

function searchFrom(ctx, depth) {
  if (ctx.overBudget) return false;
  if (++ctx.nodes > ctx.nodeBudget) {
    ctx.overBudget = true;
    return false;
  }
  const pick = pickLine(ctx);
  if (!pick) return verifyGrid(ctx.puzzle, ctx.grid);
  if (pick.count <= PLACEMENT_CAP) {
    // Branch over the line's placements.
    const { W, H } = ctx;
    let line;
    if (pick.kind === 0) {
      line = ctx.grid.subarray(pick.idx * W, (pick.idx + 1) * W);
    } else {
      for (let y = 0; y < H; y++) ctx.colBuf[y] = ctx.grid[y * W + pick.idx];
      line = ctx.colBuf;
    }
    const L = pick.kind === 0 ? W : H;
    const clue = pick.kind === 0 ? ctx.puzzle.rows[pick.idx] : ctx.puzzle.cols[pick.idx];
    const placements = ctx.worker.enumPlacements(line, L, clue, PLACEMENT_CAP + 1);
    for (const pl of placements) {
      const saved = ctx.grid;
      const g = saved.slice();
      const changed = applyPlacement(ctx, g, pick, pl);
      ctx.grid = g;
      const dd = dirtyFromChanged(ctx, pick, changed);
      const st = propagateOn(ctx, g, dd.rows, dd.cols, null);
      if (st === 'solved') return true;
      if (st === 'stuck' && !ctx.overBudget) {
        if (searchFrom(ctx, depth + 1)) return true;
      }
      ctx.grid = saved;
      if (ctx.overBudget) return false;
    }
    return false;
  }
  // Too many placements: branch on the first unknown cell of this line.
  let cell = -1;
  if (pick.kind === 0) {
    const base = pick.idx * ctx.W;
    for (let x = 0; x < ctx.W; x++) {
      if (ctx.grid[base + x] === UNK) {
        cell = base + x;
        break;
      }
    }
  } else {
    for (let y = 0; y < ctx.H; y++) {
      if (ctx.grid[y * ctx.W + pick.idx] === UNK) {
        cell = y * ctx.W + pick.idx;
        break;
      }
    }
  }
  for (const v of [FIL, EMP]) {
    const saved = ctx.grid;
    const g = saved.slice();
    g[cell] = v;
    ctx.grid = g;
    const dd = seededDirty(ctx, cell);
    const st = propagateOn(ctx, g, dd.rows, dd.cols, null);
    if (st === 'solved') return true;
    if (st === 'stuck' && !ctx.overBudget) {
      if (searchFrom(ctx, depth + 1)) return true;
    }
    ctx.grid = saved;
    if (ctx.overBudget) return false;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Per-puzzle driver: line solve, probe, search. Budgets scale with size.
// ---------------------------------------------------------------------------

function solvePuzzle(puzzle) {
  const { width: W, height: H } = puzzle;
  const cells = W * H;
  const maxLen = Math.max(W, H);
  let maxK = 0;
  for (const c of puzzle.rows) maxK = Math.max(maxK, c.length);
  for (const c of puzzle.cols) maxK = Math.max(maxK, c.length);
  const maxSide = Math.max(W, H);
  // Work budgets by size tier. Small boards solve in a few hundred line
  // solves; mid boards (40-50) are cracked by probing (~80k); big boards
  // (60-70) resist probing, so their probing share is kept small and the
  // search gets a bounded lottery ticket. Worst realistic total for a set
  // of 10 stays near 500k line solves (~20 s locally), well inside the
  // 60 s wall even on a slower grader.
  const budget = maxSide <= 30 ? 120000 : maxSide <= 50 ? 200000 : 80000;
  const probeBudget = maxSide <= 30 ? 80000 : maxSide <= 50 ? 150000 : 30000;
  const ctx = {
    puzzle,
    W,
    H,
    grid: new Int8Array(cells),
    worker: new LineWorker(maxLen, maxK),
    rowOut: new Int8Array(W),
    colBuf: new Int8Array(H),
    colOut: new Int8Array(H),
    work: 0,
    budget,
    probeBudget,
    // Search-node budget: scales with board size.
    nodeBudget: 4000 + 12 * cells,
    nodes: 0,
    overBudget: false,
  };
  let st = probeAll(ctx);
  if (st === 'solved') return { grid: ctx.grid, solved: true, work: ctx.work, nodes: ctx.nodes };
  if (st === 'stuck' && !ctx.overBudget) {
    if (searchFrom(ctx, 0)) {
      return { grid: ctx.grid, solved: true, work: ctx.work, nodes: ctx.nodes };
    }
  }
  return { grid: ctx.grid, solved: false, work: ctx.work, nodes: ctx.nodes };
}

function gridText(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const rows = [];
  for (let y = 0; y < H; y++) {
    let s = '';
    for (let x = 0; x < W; x++) s += grid[y * W + x] === FIL ? '#' : '.';
    rows.push(s);
  }
  return rows.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const { grid } = solvePuzzle(puzzle);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
