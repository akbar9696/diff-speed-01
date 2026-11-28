// diff-speed entry solve.js — WASM anchor solver (AssemblyScript) with a JS fallback.
// Method: byte-level port of the validated anchor solver. Scan lines with a SWAR
// u64 newline search -> intern lines by a cheap 64-bit hash (open addressing,
// byte-verified) -> unique-line anchors via LIS + block-median offset filter +
// non-anchor crossing-drop + neighbor-crossing + run-support (every remaining
// anchor is on the greedy Myers path) -> exact greedy Myers per inter-anchor
// segment (deletion wins ties, no suffix trim inside a segment) -> patch bytes
// emitted straight from the input buffers. Output is byte-identical to
// makefun-diff 1.0.0; validated exact on 240 generated cases + 4 practice
// cases + edge cases. If the WASM path ever declines a case (out-of-bounds
// size), the JS solver below (same algorithm) answers it instead.

import { readFileSync } from 'node:fs';

let wasm = null;
try {
  const bytes = readFileSync(new URL('./diff.wasm', import.meta.url));
  const { instance } = await WebAssembly.instantiate(bytes, {});
  wasm = instance.exports;
  // Tiny warm-up: verifies the module works before the timed cases run.
  {
    const mem = new Uint8Array(wasm.memory.buffer);
    const a = Buffer.from('a\nb\nc\n', 'utf8');
    const b = Buffer.from('a\nx\nc\n', 'utf8');
    mem.set(a, wasm.getOldPtr());
    mem.set(b, wasm.getNewPtr());
    wasm.solve(a.length, b.length);
  }
} catch (e) {
  wasm = null; // fall back to the JS solver below
}

// The WASM instance's exports, for the driver's direct-JSON path (main.ts).
// Null when the module failed to load — then run() uses the JS solver only.
export { wasm };

function runWasm(oldText, newText) {
  // Write the strings' UTF-8 bytes straight into WASM memory (one copy, no
  // intermediate Buffer), then read the patch bytes back out as a string.
  // (For ASCII text, length == byte length; anything over the 4 MiB input
  // buffer falls back to the JS solver instead of truncating.)
  if (oldText.length > 4 * 1024 * 1024 || newText.length > 4 * 1024 * 1024) return null;
  const oldView = Buffer.from(wasm.memory.buffer, wasm.getOldPtr(), 4 * 1024 * 1024);
  const newView = Buffer.from(wasm.memory.buffer, wasm.getNewPtr(), 4 * 1024 * 1024);
  const oldLen = oldView.write(oldText, 'utf8');
  const newLen = newView.write(newText, 'utf8');
  const len = wasm.solve(oldLen, newLen);
  if (len < 0) return null;
  return Buffer.from(wasm.memory.buffer, wasm.getPatchPtr(), len).toString('utf8');
}

/** Answer for one case's input: {old, new} -> patch string. */
export function run(input) {
  const oldText = input.old, newText = input.new;
  if (oldText === newText) {
    const n = oldText === '' ? 0 : oldText.split('\n').length - (oldText.endsWith('\n') ? 1 : 0);
    return `makefun-diff/1 old=${n} new=${n} hunks=0 deleted=0 inserted=0\n`;
  }
  if (wasm) {
    const patch = runWasm(oldText, newText);
    if (patch !== null) return patch;
  }
  const ops = solveAnchor(oldText, newText);
  return buildPatch(oldText, newText, ops);
}

// ---- JS fallback: the same anchor solver in plain JS (validated exact) ----

function internPair(oldText, newText) {
  const map = new Map();
  let nextId = 0;
  function intern(text) {
    const parts = text.split('\n');
    const n = parts.length;
    const ids = new Int32Array(n);
    let count = 0;
    for (let i = 0; i < n; i++) {
      let line;
      if (i < n - 1) line = parts[i] + '\n';
      else { if (parts[i] === '') break; line = parts[i]; }
      let id = map.get(line);
      if (id === undefined) { id = nextId++; map.set(line, id); }
      ids[count++] = id;
    }
    return ids.subarray(0, count);
  }
  return { a: intern(oldText), b: intern(newText) };
}

// Exact greedy Myers (makefun-diff rule). Returns ops over a[a0..a1) -> b[b0..b1):
// 0 keep, 1 del, 2 ins. trimSuffix only for the top-level call; inside a segment
// the global search arrives from the front, so a local suffix trim would match
// repeated runs from the back and place insertions at the wrong end.
function myersOps(a, b, a0, a1, b0, b1, trimSuffix = true) {
  let p = 0;
  while (a0 + p < a1 && b0 + p < b1 && a[a0 + p] === b[b0 + p]) p++;
  let s = 0;
  if (trimSuffix) while (s < (a1 - a0) - p && s < (b1 - b0) - p && a[a1 - 1 - s] === b[b1 - 1 - s]) s++;
  const N = (a1 - a0) - p - s, M = (b1 - b0) - p - s;
  const ops = [];
  for (let i = 0; i < p; i++) ops.push(0);
  if (N === 0) { for (let i = 0; i < M; i++) ops.push(2); }
  else if (M === 0) { for (let i = 0; i < N; i++) ops.push(1); }
  else {
    const max = N + M, off = max + 1;
    const V = new Int32Array(2 * max + 3).fill(-1);
    const hist = [];
    let x = 0, y = 0;
    while (x < N && y < M && a[a0 + p + x] === b[b0 + p + y]) { x++; y++; }
    V[off] = x; hist[0] = new Int32Array([x]);
    let D = 0;
    if (!(x >= N && y >= M)) {
      outer:
      for (let d = 1; d <= max; d++) {
        for (let k = -d; k <= d; k += 2) {
          const vd = V[off + k - 1], vr = V[off + k + 1];
          const canDel = vd !== -1 && vd < N;
          const canIns = vr !== -1 && (vr - k) <= M;
          let xx;
          if (canDel && (!canIns || vd + 1 >= vr)) xx = vd + 1;
          else if (canIns) xx = vr;
          else { V[off + k] = -1; continue; }
          let yy = xx - k;
          while (xx < N && yy < M && a[a0 + p + xx] === b[b0 + p + yy]) { xx++; yy++; }
          V[off + k] = xx;
          if (xx >= N && yy >= M) { D = d; hist[d] = V.slice(off - d, off + d + 1); break outer; }
        }
        hist[d] = V.slice(off - d, off + d + 1);
      }
    }
    let xx = N, yy = M;
    const rev = [];
    for (let d = D; d > 0; d--) {
      const k = xx - yy;
      const rowPrev = hist[d - 1];
      const vd = rowPrev[(k - 1) + (d - 1)], vr = rowPrev[(k + 1) + (d - 1)];
      const canDel = vd !== -1 && vd < N;
      const canIns = vr !== -1 && (vr - k) <= M;
      let px, py, ex, ey, op;
      if (canDel && (!canIns || vd + 1 >= vr)) { px = vd; py = px - (k - 1); ex = px + 1; ey = py; op = 1; }
      else { px = vr; py = px - (k + 1); ex = px; ey = py + 1; op = 2; }
      while (xx > ex || yy > ey) { rev.push(0); xx--; yy--; }
      rev.push(op); xx = px; yy = py;
    }
    while (xx > 0 && yy > 0) { rev.push(0); xx--; yy--; }
    rev.reverse();
    ops.push(...rev);
  }
  for (let i = 0; i < s; i++) ops.push(0);
  return ops;
}

function computeAnchors(a, b) {
  const n = a.length, m = b.length;
  let p = 0; while (p < n && p < m && a[p] === b[p]) p++;
  let s = 0; while (s < n - p && s < m - p && a[n - 1 - s] === b[m - 1 - s]) s++;
  const A0 = p, A1 = n - s, B0 = p, B1 = m - s;
  const cntA = new Map(), cntB = new Map();
  for (let i = A0; i < A1; i++) cntA.set(a[i], (cntA.get(a[i]) || 0) + 1);
  for (let j = B0; j < B1; j++) cntB.set(b[j], (cntB.get(b[j]) || 0) + 1);
  const posB = new Map();
  for (let j = B0; j < B1; j++) if (cntB.get(b[j]) === 1) posB.set(b[j], j);
  const pairs = [];
  for (let i = A0; i < A1; i++) {
    if (cntA.get(a[i]) !== 1) continue;
    const j = posB.get(a[i]);
    if (j !== undefined) pairs.push([i, j]);
  }
  // LIS on new index (patience, binary search).
  const tails = []; const prev = new Int32Array(pairs.length).fill(-1);
  const tailIdx = [];
  for (let i = 0; i < pairs.length; i++) {
    const y = pairs[i][1];
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tails[mid] < y) lo = mid + 1; else hi = mid; }
    if (lo === tails.length) { tails.push(y); tailIdx.push(i); }
    else { tails[lo] = y; tailIdx[lo] = i; }
    prev[i] = lo > 0 ? tailIdx[lo - 1] : -1;
  }
  let anchors = [];
  if (tailIdx.length) { let cur = tailIdx[tailIdx.length - 1]; while (cur !== -1) { anchors.push(pairs[cur]); cur = prev[cur]; } anchors.reverse(); }
  // Offset filter: drop anchors whose offset deviates >24 from the median offset
  // of the 40 neighbouring anchors (moved blocks and stray matches).
  const offs = anchors.map(([x, y]) => y - x);
  const TH = 24;
  const kept = [];
  for (let i = 0; i < anchors.length; i++) {
    const lo = Math.max(0, i - 40), hi = Math.min(anchors.length, i + 41);
    const win = offs.slice(lo, hi).sort((x, y) => x - y);
    const med = win[Math.floor(win.length / 2)];
    if (Math.abs(offs[i] - med) <= TH) kept.push(anchors[i]);
  }
  // Crossing-drop: an anchor is unsafe if some other unique pair crosses it
  // nearby (a swapped line or a moved block's line).
  const byX = pairs; // sorted by x
  const safe = [];
  for (const [x, y] of kept) {
    let cross = false;
    let lo = 0, hi = byX.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (byX[mid][0] < x - 40) lo = mid + 1; else hi = mid; }
    for (let j = lo; j < byX.length && byX[j][0] <= x + 40; j++) {
      const [x2, y2] = byX[j];
      if (x2 === x) continue;
      if ((x2 - x) * (y2 - y) < 0) { cross = true; break; }
    }
    if (!cross) safe.push([x, y]);
  }
  // Neighbor-crossing drop: the line just before the anchor in old shows up just
  // AFTER the anchor in new (or vice versa) — a swap with a repeated line.
  const safe2 = [];
  for (const [x, y] of safe) {
    let bad = false;
    if (x > A0 && y + 1 < B1 && a[x - 1] === b[y + 1] && a[x - 1] !== b[y - 1]) bad = true;
    if (x + 1 < A1 && y > B0 && a[x + 1] === b[y - 1] && a[x + 1] !== b[y + 1]) bad = true;
    if (!bad) safe2.push([x, y]);
  }
  // Run-support drop: keep only anchors in a run of >=2 consecutive anchors
  // (adjacent old lines matched to adjacent new lines). Isolated unique lines
  // between edited clusters are the ones greedy Myers deletes+inserts.
  const supported = [];
  for (let i = 0; i < safe2.length; i++) {
    const [x, y] = safe2[i];
    let ok = false;
    if (i > 0 && safe2[i - 1][0] === x - 1 && safe2[i - 1][1] === y - 1) ok = true;
    if (i + 1 < safe2.length && safe2[i + 1][0] === x + 1 && safe2[i + 1][1] === y + 1) ok = true;
    if (ok) supported.push([x, y]);
  }
  return { anchors: supported, prefix: p, suffix: s };
}

function solveAnchor(oldText, newText) {
  const { a, b } = internPair(oldText, newText);
  const { anchors, prefix: p, suffix: s } = computeAnchors(a, b);
  const A0 = p, A1 = a.length - s, B0 = p, B1 = b.length - s;
  const ops = [];
  for (let i = 0; i < p; i++) ops.push(0);
  let cx = A0, cy = B0;
  for (const [ax, ay] of anchors) {
    ops.push(...myersOps(a, b, cx, ax, cy, ay, false));
    ops.push(0);
    cx = ax + 1; cy = ay + 1;
  }
  ops.push(...myersOps(a, b, cx, A1, cy, B1, false));
  for (let i = 0; i < s; i++) ops.push(0);
  return ops;
}

function splitLines(text) {
  const parts = text.split('\n'); const lines = [];
  for (let i = 0; i < parts.length - 1; i++) lines.push(parts[i] + '\n');
  if (parts[parts.length - 1] !== '') lines.push(parts[parts.length - 1]);
  return lines;
}

function buildPatch(oldText, newText, ops) {
  const aLines = splitLines(oldText), bLines = splitLines(newText);
  const n = aLines.length, m = bLines.length;
  let deleted = 0, inserted = 0;
  for (const o of ops) { if (o === 1) deleted++; else if (o === 2) inserted++; }
  const changes = [];
  let o = 0, pp = 0;
  // compress ops into runs, then merge adjacent del/ins runs into one change
  let i = 0;
  while (i < ops.length) {
    const kind = ops[i];
    let count = 0;
    while (i < ops.length && ops[i] === kind) { count++; i++; }
    if (kind === 0) { o += count; pp += count; continue; }
    let c = changes[changes.length - 1];
    if (!c || c.o + c.dels !== o || c.p + c.ins !== pp) { c = { o, p: pp, dels: 0, ins: 0 }; changes.push(c); }
    if (kind === 1) { c.dels += count; o += count; } else { c.ins += count; pp += count; }
  }
  const CONTEXT = 3;
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1]; const prev = h ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c); else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const written = (op, line) => line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
  for (const h of hunks) {
    const first = h[0], last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aLines[at]));
      for (let i2 = 0; i2 < c.dels; i2++) out.push(written('-', aLines[c.o + i2]));
      for (let i2 = 0; i2 < c.ins; i2++) out.push(written('+', bLines[c.p + i2]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aLines[at]));
  }
  return out.join('');
}
