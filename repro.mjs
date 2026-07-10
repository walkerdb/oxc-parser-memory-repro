// Demonstrates that oxc-parser's parseSync retains native (Rust-side) memory
// for every parse until the event loop turns, because ParseResult is a NAPI
// class freed only by a deferred NAPI finalizer.
//
// Modes:
//   node repro.mjs sync            # baseline: RSS grows linearly, unbounded
//   node --expose-gc repro.mjs gc  # forced GC every 1k parses: still grows
//   node repro.mjs yield           # setImmediate every 1k parses: RSS stays flat
import { setImmediate as setImmediateP } from "node:timers/promises"

import { parseSync } from "oxc-parser"

const PARSE_COUNT = 50_000
const REPORT_EVERY = 5_000
const TICK_EVERY = 1_000

const mode = process.argv[2] ?? "sync"
if (!["sync", "gc", "yield"].includes(mode)) {
	console.error(`Unknown mode "${mode}". Use: sync | gc | yield`)
	process.exit(1)
}
if (mode === "gc" && typeof globalThis.gc !== "function") {
	console.error("gc mode requires --expose-gc")
	process.exit(1)
}

// A realistic ~5KB TypeScript module, generated so the repro is self-contained.
function makeSource(seed) {
	const lines = [
		`import { useEffect, useState } from "react"`,
		`import type { Widget${seed} } from "./types"`,
		`export const CONFIG_${seed} = { retries: ${seed % 7}, timeoutMs: ${1000 + seed} }`,
	]
	for (let i = 0; i < 30; i++) {
		lines.push(`
export function compute${seed}x${i}(input: Array<Widget${seed}>): number {
	const filtered = input.filter(widget => widget.enabled && widget.priority > ${i})
	const total = filtered.reduce((sum, widget) => sum + widget.weight * ${i + 1}, 0)
	if (total > CONFIG_${seed}.timeoutMs) {
		return Math.min(total, Number.MAX_SAFE_INTEGER)
	}
	return total
}`)
	}
	return lines.join("\n")
}

// Round-robin over a handful of distinct sources so string interning or
// per-source caching can't explain the growth.
const sources = Array.from({ length: 16 }, (_, i) => makeSource(i))
const sourceBytes = sources.reduce((sum, s) => sum + s.length, 0) / sources.length

function rssMb() {
	return (process.memoryUsage.rss() / 1024 / 1024).toFixed(0)
}

console.log(`mode=${mode} parses=${PARSE_COUNT} avgSourceSize=${(sourceBytes / 1024).toFixed(1)}KB`)
console.log(`start rss=${rssMb()}MB`)

let importCount = 0
const startTime = Date.now()
for (let i = 1; i <= PARSE_COUNT; i++) {
	const result = parseSync(`file${i % 16}.ts`, sources[i % 16])
	importCount += result.module.staticImports.length

	if (i % TICK_EVERY === 0) {
		if (mode === "gc") globalThis.gc()
		if (mode === "yield") await setImmediateP()
	}
	if (i % REPORT_EVERY === 0) {
		console.log(`  ${i}/${PARSE_COUNT} rss=${rssMb()}MB`)
	}
}

const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
console.log(`DONE mode=${mode} imports=${importCount} rss=${rssMb()}MB time=${elapsed}s`)
