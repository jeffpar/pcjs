#!/usr/bin/env node
/**
 * @fileoverview Runs the PCjs regression tests
 * @author Jeff Parsons
 * @copyright © 2012-2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * Usage:
 *
 *      node tests/run.js [--verbose] [name ...]
 *
 * With no names, every test runs; otherwise, only tests whose names contain one of the given strings run.
 * The exit code is 0 if every test that ran passed, and 1 otherwise.
 *
 * Each test is a module that exports name, description, and run(root, options), which returns a Promise
 * for {pass, message, log}; add new tests to the list below.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

const tests = [
    "./diskimage/lfn/test.js",
    "./pcx86/test386/test.js",
];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const options = { verbose: args.includes("--verbose") };
const filters = args.filter((arg) => !arg.startsWith("--"));

let ran = 0, failed = 0;
for (let file of tests) {
    const test = await import(file);
    if (filters.length && !filters.some((filter) => test.name.includes(filter))) continue;
    ran++;
    console.log(`${test.name}: ${test.description}`);
    const start = Date.now();
    let result;
    try {
        result = await test.run(root, options);
    } catch (err) {
        result = { pass: false, message: err.stack || err.message };
    }
    const secs = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`  ${result.pass? "PASS" : "FAIL"} (${secs}s): ${result.message}`);
    if (!result.pass && result.log) console.log(`  output saved in ${path.relative(process.cwd(), result.log)}`);
    if (!result.pass) failed++;
}
if (!ran) {
    console.log("no tests matched");
    process.exit(1);
}
console.log(`${ran - failed} of ${ran} test(s) passed`);
process.exit(failed? 1 : 0);
