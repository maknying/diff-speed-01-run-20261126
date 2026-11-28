// A fast drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly makefun-diff 1.0.0's patch of { old, new } as one
// JSON string: lines cut after every "\n" (a \r stays part of its line),
// common prefix then common suffix trimmed, then Myers's greedy search with
// the deletion-wins tie-break, no edge-diagonal pruning, snakes followed to
// the end, first path to reach both ends wins; hunks of 3 context lines,
// change runs at most 6 kept lines apart share a hunk; a line with no
// trailing newline is written with one and followed by "%".
//
// Why it is fast: lines are interned to integer ids once (one Map for both
// texts, SlicedString keys, no content ever copied), and the search runs on
// those ids. The search keeps, per depth d, one small Int32Array row holding
// the furthest x reached on each diagonal k (row d, index k+d); rows are
// pooled and reused across cases, so the hot loop does one V read, one V
// write and one snake probe per (d, k) and allocates nothing at all. The
// script is rebuilt by backtracking the rows. Output lines are pushed as
// (op, line) pairs and joined once, never concatenated per line.

/** Run kinds in the edit script. */
const KEEP = 0;
const DEL = 1;
const INS = 2;

/** Pooled V rows: rows[d] is an Int32Array(2d+1), diagonal k at index k+d. */
const rows = [];

/** The row for depth d, allocated once and reused. */
function rowFor(d) {
  let r = rows[d];
  if (r === undefined) {
    r = new Int32Array(2 * d + 1);
    rows[d] = r;
  }
  return r;
}

/** Cut a text after every "\n"; a last line with no "\n" is a line too. */
function linesOf(text) {
  const out = [];
  let at = 0;
  for (;;) {
    const nl = text.indexOf('\n', at);
    if (nl < 0) {
      if (at < text.length) out.push(text.slice(at));
      return out;
    }
    out.push(text.slice(at, nl + 1));
    at = nl + 1;
  }
}

/**
 * The edit script of the middle slices, as [kind, count] runs in order.
 * a and b are Int32Array line-id slices (views, no copies), aOff/bOff their
 * starts in the full id arrays, n/m their lengths. Identical in every
 * decision to makefun-diff's editRuns: same candidates, same bounds, same
 * deletion-wins tie-break, same first path to reach both ends.
 */
function scriptOf(a, n, b, m) {
  // Depth 0: the snake from the first lines.
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) {
    x++;
    y++;
  }
  const first = rowFor(0);
  first[0] = x;
  if (x === n && y === m) return [];

  const maxD = n + m;
  let D = -1;
  let kEnd = 0;
  outer: for (let d = 1; d <= maxD; d++) {
    const pv = rowFor(d - 1);
    const cv = rowFor(d);
    const twoD = 2 * d;
    let vd = -1; // V[d-1][k-1], carried: it is the previous step's vi
    for (let idx = 0, k = -d; k <= d; idx += 2, k += 2) {
      const vi = idx < twoD ? pv[idx] : -1; // V[d-1][k+1]
      let xDel = -2;
      let xIns = -2;
      if (vd >= 0 && vd < n) xDel = vd + 1;
      if (vi >= 0 && vi - k <= m) xIns = vi;
      x = xDel >= xIns ? xDel : xIns;
      if (x === -2) {
        cv[idx] = -1;
        vd = vi;
        continue;
      }
      y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      cv[idx] = x;
      if (x === n && y === m) {
        D = d;
        kEnd = k;
        break outer;
      }
      vd = vi;
    }
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the winning path backwards: one move and the snake after it, per depth.
  const moves = new Uint8Array(D + 1);
  const snakes = new Int32Array(D + 1);
  x = rows[D][kEnd + D];
  let k = kEnd;
  for (let d = D; d >= 1; d--) {
    const pv = rows[d - 1];
    const r = k + d;
    const vd = pv[r - 2]; // V[d-1][k-1]; undefined past the row's edge
    const vi = pv[r]; // V[d-1][k+1]; undefined past the row's edge
    let xDel = -2;
    let xIns = -2;
    if (vd >= 0 && vd < n) xDel = vd + 1;
    if (vi >= 0 && vi - k <= m) xIns = vi;
    let xMid;
    let prevK;
    if (xDel >= xIns) {
      moves[d] = DEL;
      xMid = xDel;
      prevK = k - 1;
    } else {
      moves[d] = INS;
      xMid = xIns;
      prevK = k + 1;
    }
    snakes[d] = x - xMid;
    x = pv[prevK + d - 1];
    k = prevK;
  }

  const runs = [];
  if (x > 0) runs.push([KEEP, x]);
  for (let d = 1; d <= D; d++) {
    const kind = moves[d];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1]++;
    else runs.push([kind, 1]);
    if (snakes[d] > 0) runs.push([KEEP, snakes[d]]);
  }
  return runs;
}

/** Intern a line array to ids with the shared map; equal lines share an id. */
function toIds(lines, ids) {
  const out = new Int32Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = ids.size;
      ids.set(s, id);
    }
    out[i] = id;
  }
  return out;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const aLines = linesOf(input.old);
  const bLines = linesOf(input.new);
  const n = aLines.length;
  const m = bLines.length;

  // Intern lines to ids, one map for both texts, so equal lines share an id
  // and the search compares integers.
  const ids = new Map();
  const A = toIds(aLines, ids);
  const B = toIds(bLines, ids);

  // Common prefix, then common suffix of what is left.
  let pre = 0;
  const shared = n < m ? n : m;
  while (pre < shared && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < n - pre && suf < m - pre && A[n - 1 - suf] === B[m - 1 - suf]) suf++;

  const mid = scriptOf(A.subarray(pre, n - suf), n - pre - suf, B.subarray(pre, m - suf), m - pre - suf);
  const runs = [];
  const addRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  };
  addRun(KEEP, pre);
  for (let i = 0; i < mid.length; i++) addRun(mid[i][0], mid[i][1]);
  addRun(KEEP, suf);

  // Change runs: stretches of deletions and insertions between kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const kind = runs[i][0];
    const count = runs[i][1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DEL) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // Hunks: change runs at most 6 kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }

  const oldBare = n > 0 && !aLines[n - 1].endsWith('\n');
  const newBare = m > 0 && !bLines[m - 1].endsWith('\n');
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) {
        const ln = aLines[at];
        if (at === n - 1 && oldBare) out.push('=', ln, '\n%\n');
        else out.push('=', ln);
      }
      for (let i = 0; i < c.dels; i++) {
        const li = c.o + i;
        const ln = aLines[li];
        if (li === n - 1 && oldBare) out.push('-', ln, '\n%\n');
        else out.push('-', ln);
      }
      for (let i = 0; i < c.ins; i++) {
        const li = c.p + i;
        const ln = bLines[li];
        if (li === m - 1 && newBare) out.push('+', ln, '\n%\n');
        else out.push('+', ln);
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const ln = aLines[at];
      if (at === n - 1 && oldBare) out.push('=', ln, '\n%\n');
      else out.push('=', ln);
    }
  }
  return out.join('');
}
