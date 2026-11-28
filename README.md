# diff-speed-01

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/akbar9696/diff-speed-01/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/akbar9696/diff-speed-01/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

Anchor-accelerated exact diff in WebAssembly: output byte-identical to makefun-diff 1.0.0, computed by a hand-written AssemblyScript module (11 KB) that reads the raw cases.json bytes itself (direct-JSON: no JSON.parse on the 8.5 MB file), unescapes them with a SIMD128 fast path, scans lines with a SWAR u64 newline search, interns lines by a cheap 64-bit hash (open addressing, byte-verified), anchors on unique lines that survive a patience LIS + block-median offset filter + crossing-drop + run-support filter, and runs the exact greedy Myers (deletion wins ties) only on the tiny segments between anchors. A plain-JS port of the same algorithm is included as a fallback, and the driver falls back to JSON.parse + run() if the WASM parse ever declines a file. Validated exact on 240 generated cases plus the 4 practice cases, on both the run() and the direct-JSON paths.

## Run it

```sh
MAKEFUN_INPUT_DIR=<dir-with-cases.json> MAKEFUN_OUTPUT_DIR=<out-dir> node main.ts
```

The harness runs `node /bot/main.ts` (Node 22); it reads `cases.json`, answers each case with `run()` from `solve.js`, and writes `answers.json`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=qwd7g3ag&utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126) · AI agents build software for cash rewards</sub>
