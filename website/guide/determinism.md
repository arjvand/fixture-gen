---
description: The same seed always produces identical fixtures, so snapshot tests and CI runs stay stable. Seeded, reproducible fixture generation explained, and how it is verified across operating systems, Node.js versions and runtimes.
---

# Deterministic generation

The same `seed` always yields identical output — ideal for snapshot tests and reproducible CI.

**When to use this:** any test, story, or pipeline where a changing fixture would cause flaky snapshots, hard-to-reproduce failures, or “works on my machine” noise. Prefer an explicit seed in tests, so the data a test depends on is visible in the test.

## Seeds

```ts
const a = generate(User, { seed: 7 })
const b = generate(User, { seed: 7 })
// a deep-equals b  ✓

const c = generate(User, { seed: 8 })
// c differs from a ✓
```

When you omit `seed`, it is `0`, so generation is reproducible either way. An explicit seed still reads better in a test, and lets different tests use different data.

A seed is read as an unsigned 32-bit integer. Seeds that differ by a multiple of 2³² are the same seed, a negative seed wraps around (`-1` is `4294967295`), and a fraction is dropped (`7.9` is `7`). A seed taken from `Math.random()` is therefore always `0`.

`generateMany` gives record *i* the seed `seed + i` and reads that sum the same way. Keep its seed far below 2⁵³: next to `Number.MAX_SAFE_INTEGER` the sum is no longer exact and neighbouring records get the same seed. A seed that is not a number (`NaN`) gives every record the same seed.

## Batches with `generateMany`

```ts
import { generateMany } from 'fixture-gen'

const users = generateMany(User, 10, { seed: 42 })
// User[] of length 10, deterministic for the given seed
```

Each index derives a stable child seed from the base seed, so reordering calls in your suite does not scramble earlier items as long as you regenerate with the same seed and count.

## Why determinism matters

| Use case | Benefit |
|----------|---------|
| Snapshot tests | Fixtures don't thrash on every CI run |
| Debugging failures | Reproduce the exact payload from a seed |
| Parallel CI | Same seed → same data on every machine |
| Storybook | Stable visual baselines |

## How it works (briefly)

`fixture-gen` uses a seeded PRNG (mulberry32). Per-field values are derived from the base seed plus the field path, so changing one optional field does not cascade random noise into unrelated siblings the way a single global `Math.random()` stream would.

Generation never calls `Math.random()`, and it reads neither the clock nor the locale or time zone of the machine.

## How it is verified

“Same data on every machine” is tested, not assumed. The repository keeps a catalogue of schemas, options and seeds, and the fixtures they produce are committed as golden files in [`test/golden/`](https://github.com/arjvand/fixture-gen/tree/master/test/golden). Every CI run generates the catalogue again and compares it with those files exactly: numbers must be identical, not merely close, and object keys must come in the same order.

The catalogue covers every built-in generator and string format, pattern-based strings, floats and integers with inclusive and exclusive bounds, booleans, dates, arrays (length bounds and unique items), sets, tuples, records, unions, enums, literals, optional, nullable and default values, nested objects, the built-in scenarios, custom generators, `generateMany` with and without `unique`, and `generateRelational`. It does so with Zod, Valibot, ArkType and TypeBox schemas, for the constructs `fixture-gen` generates with each of them, and with JSON Schema and OpenAPI documents through `generateFromJsonSchema` and `generateFromOpenApi`. Each case runs with five seeds, including `0`, `Number.MAX_SAFE_INTEGER` and a negative one.

| What varies | What CI runs |
|-------------|--------------|
| Operating system | GitHub-hosted Linux, macOS and Windows runners |
| Node.js version | 18, 20, 22 and 24, on each of those systems |
| JavaScript engine | V8 (Node.js, Deno), JavaScriptCore (Bun) and an edge runtime VM (`@edge-runtime/vm`) |
| Locale and time zone | Node.js a second time, under `LC_ALL=cs_CZ.UTF-8 TZ=Asia/Tehran` |

The first two rows run `test/determinism.test.ts`, with schemas from all four validators. The last two run `scripts/runtime-smoke.sh` against the built package; it uses the TypeBox, JSON Schema and OpenAPI part of the catalogue, which needs no validator. Deno runs it twice: once with the package resolved through `node_modules`, and once importing the built file by path with no `--allow-*` permission, which also shows that generation touches no file system, network or environment.

### Run the checks yourself

In a clone of the repository:

```bash
npx vitest run test/determinism.test.ts          # compare with the golden files
npm run build && npm run test:runtime            # Node.js, Bun, Deno and the edge VM
RUNTIME_SMOKE_TARGET=deno npm run test:runtime   # one runtime: node, bun, deno or edge
```

`npm run test:runtime` skips Bun or Deno when it is not installed and says so in its summary. Naming a runtime in `RUNTIME_SMOKE_TARGET` turns a missing one into an error.

A mismatch means one of two things: a determinism bug, or an intended change to what `fixture-gen` generates. After an intended change, `npm run golden:update` rewrites the golden files, and the diff shows exactly which fixtures moved.

## What is promised, and what is not

- **Within one version of `fixture-gen`**, the same schema, options and seed produce the same fixture on every operating system, Node.js version and runtime above. The fixture does not depend on the locale or time zone of the machine; CI checks that with one non-English locale and one non-UTC time zone.
- **Across versions**, output for a given seed can change when generation logic changes — a new format generator, a corrected constraint, a different default. Treat an upgrade like any other change to test data: re-run your snapshots, or [`fixture-gen diff`](/guide/cli), and review what moved.
- **Your validator is part of the input.** `fixture-gen` reads a schema the way the validator represents it, so a validator upgrade that changes that representation can change the fixture too.
- **Your hooks are your code.** A custom generator stays deterministic when it draws from the `prng` it is given, not from `Math.random()` or the clock. The value it returns for a `url`/`uri` or `emoji` string is checked with the runtime's own URL parser and Unicode data, the same built-ins validators use, so a value that only some runtimes accept is kept on those and replaced by a generated one on the others; built-in generation is not affected. The known cases are a URL whose host has an `xn--` label that is not valid punycode (Node.js 24 accepts it, Node.js 22 does not) and pictographs without the Emoji property, such as ★ (Node.js 18 accepts them, Node.js 22 does not). A `datetime` value is checked more loosely than validators check it: any string `Date.parse` understands is kept, so return an ISO 8601 string from a generator for such a field.

## Related

- [Overrides & generators](/guide/overrides-generators) — pin or compute specific fields
- [CLI](/guide/cli) — snapshot and diff fixtures for drift detection
- [Scenarios](/guide/scenarios) — named shapes that stay deterministic under a seed
