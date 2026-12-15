#!/usr/bin/env node
// Static architecture check over src/:
// 1. Fails on any circular import cycle across src/**/*.js.
// 2. Enforces one-way layer boundaries:
//    - src/utils/* may only import src/state.js and src/utils/*
//    - src/ui/* may only import src/state.js, src/utils/*, and src/ui/*
//    - src/data/* may only import src/state.js, src/utils/*, and src/data/*
//    - src/bcamplifier.core.js may only be imported by src/index.js

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as acorn from "acorn";

const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
);
const srcDir = path.join(rootDir, "src");

function listJsFiles(dir) {
    return readdirSync(dir)
        .sort()
        .flatMap((entry) => {
            const fullPath = path.join(dir, entry);
            if (statSync(fullPath).isDirectory()) {
                return listJsFiles(fullPath);
            }
            return entry.endsWith(".js") && entry !== "userscript.meta.js"
                ? [fullPath]
                : [];
        });
}

function toPosixRel(filePath) {
    return path.relative(rootDir, filePath).split(path.sep).join("/");
}

function getLayer(relPath) {
    if (relPath === "src/index.js") return "entry";
    if (relPath === "src/bcamplifier.core.js") return "core";
    if (relPath === "src/state.js") return "state";
    if (relPath.startsWith("src/utils/")) return "utils";
    if (relPath.startsWith("src/ui/")) return "ui";
    if (relPath.startsWith("src/data/")) return "data";
    if (relPath.startsWith("src/features/")) return "features";
    return "other";
}

const ALLOWED_TARGETS_BY_LAYER = {
    state: new Set([]),
    utils: new Set(["state", "utils"]),
    ui: new Set(["state", "utils", "ui"]),
    data: new Set(["state", "utils", "data"]),
    features: new Set(["state", "utils", "ui", "data", "features"]),
    core: new Set(["state", "utils", "ui", "data", "features"]),
    entry: new Set(["core"]),
};

const files = listJsFiles(srcDir);
const graph = new Map();
const layerViolations = [];

for (const file of files) {
    const rel = toPosixRel(file);
    const source = readFileSync(file, "utf8");
    const ast = acorn.parse(source, {
        ecmaVersion: 2022,
        sourceType: "module",
    });

    const targets = [];
    for (const stmt of ast.body) {
        let spec = "";
        if (
            (stmt.type === "ImportDeclaration" ||
                stmt.type === "ExportNamedDeclaration" ||
                stmt.type === "ExportAllDeclaration") &&
            stmt.source &&
            typeof stmt.source.value === "string"
        ) {
            spec = stmt.source.value;
        }
        if (!spec.startsWith(".")) {
            continue;
        }

        const resolved = toPosixRel(
            path.resolve(path.dirname(file), spec),
        );
        targets.push(resolved);

        const srcLayer = getLayer(rel);
        const dstLayer = getLayer(resolved);
        const allowed = ALLOWED_TARGETS_BY_LAYER[srcLayer];
        if (allowed && !allowed.has(dstLayer)) {
            layerViolations.push(
                `${rel} (${srcLayer}) -> ${resolved} (${dstLayer})`,
            );
        }
    }

    graph.set(rel, targets);
}

// Detect all simple cycles via DFS with 3-color marking.
const WHITE = 0;
const GRAY = 1;
const BLACK = 2;
const color = new Map();
const stack = [];
const cycles = [];
const cycleKeys = new Set();

function dfs(node) {
    color.set(node, GRAY);
    stack.push(node);

    for (const next of graph.get(node) || []) {
        const nextColor = color.get(next) || WHITE;
        if (nextColor === GRAY) {
            const start = stack.indexOf(next);
            const cycle = [...stack.slice(start), next];
            const key = cycle.join(" -> ");
            if (!cycleKeys.has(key)) {
                cycleKeys.add(key);
                cycles.push(key);
            }
        } else if (nextColor === WHITE && graph.has(next)) {
            dfs(next);
        }
    }

    stack.pop();
    color.set(node, BLACK);
}

for (const node of graph.keys()) {
    if ((color.get(node) || WHITE) === WHITE) {
        dfs(node);
    }
}

let failed = false;
if (layerViolations.length) {
    failed = true;
    console.error("Layer boundary violations:");
    for (const violation of layerViolations) {
        console.error(`  ${violation}`);
    }
}

if (cycles.length) {
    failed = true;
    console.error("Circular dependencies detected:");
    for (const cycle of cycles) {
        console.error(`  ${cycle}`);
    }
}

if (failed) {
    process.exit(1);
}

console.log(`architecture_ok: ${files.length} modules, 0 cycles, 0 layer violations`);
