/**
 * @fileoverview Runs test386 (software/pcx86/test/cpu/80386/test386.asm) on PCx86 under pc.js
 * @author Jeff Parsons
 * @copyright © 2012-2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * test386 sends a record for every arithmetic, logical, multiply and divide test it runs to COM2,
 * which machine.json binds to the console.  We compare those records with test386.txt, which was captured
 * on real 80386 hardware, and once the output is complete, we stop the CPU and confirm that it's sitting
 * on test386's final "spin" instruction (a real-mode JZ to itself in the F000 segment) and not on its
 * protected-mode "error" loop.
 *
 * pc.js debugger commands (here, just CTRL-D to stop the CPU) must be typed one character at a time.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const name = "pcx86/test386";
export const description = "80386 instruction tests (test386.asm) compared against real 80386 output";

const STALL_MS = 60 * 1000;             // give up if no new records arrive for this long
const TIMEOUT_MS = 20 * 60 * 1000;      // and give up entirely after this long

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * parseRecords(text)
 *
 * Each record is a line containing a test name followed by register values (eg, "EAX=00000000") and an
 * optional "#DE" (Divide Error), ending with a "PS=" value; any other lines (eg, pc.js messages) are ignored.
 *
 * @param {string} text
 * @returns {Array.<string>}
 */
function parseRecords(text)
{
    let records = [];
    for (let line of text.split('\n')) {
        line = line.trim();
        if (/^[A-Z][A-Z0-9]* (EAX|EDX|PS)=.* PS=[0-9A-F]{4}$/.test(line)) records.push(line);
    }
    return records;
}

/**
 * getErrorOffset(root)
 *
 * Finds test386's "error" label in its listing; the ROM is assembled at offset 0 but runs at offset 0x100.
 *
 * @param {string} root
 * @returns {number} (offset of the "error" loop within the ROM's segment, or -1 if unknown)
 */
function getErrorOffset(root)
{
    try {
        let listing = fs.readFileSync(path.join(root, "software/pcx86/test/cpu/bin/test386.lst"), "latin1");
        let match = listing.match(/^\s*\d+\s+([0-9A-F]{8})\s+[0-9A-F]+\s+error:/m);
        if (match) return parseInt(match[1], 16) + 0x100;
    } catch (err) {
        // (no listing, so we just won't label the error loop)
    }
    return -1;
}

/**
 * run(root, options)
 *
 * @param {string} root (the repository's root directory)
 * @param {Object} options ({verbose})
 * @returns {Promise<{pass: boolean, message: string, log: string}>}
 */
export async function run(root, options = {})
{
    const dir = path.join(root, "tests/pcx86/test386");
    const tmpDir = path.join(dir, "tmp");
    const logFile = path.join(tmpDir, "output.txt");
    const expected = parseRecords(fs.readFileSync(path.join(root, "software/pcx86/test/cpu/80386/test386.txt"), "utf8"));
    fs.mkdirSync(tmpDir, { recursive: true });

    const child = spawn(process.execPath, [path.join(root, "tools/pc/pc.js"), path.relative(root, path.join(dir, "machine.json"))], {
        cwd: root, stdio: ["pipe", "pipe", "pipe"]
    });
    let exited = false;
    child.on("exit", () => exited = true);

    /*
     * All output goes into one string: the test records, then the debugger's output when we stop the CPU.
     */
    let output = "";
    const onData = (data) => output += data.toString().replace(/\r/g, "");
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);

    const type = async (keys) => {
        for (let ch of keys) {
            if (exited) return;
            child.stdin.write(ch);
            await sleep(100);
        }
    };
    const waitFor = async (pattern, ms) => {
        for (let t = 0; t < ms && !exited; t += 100) {
            if (pattern.test(output)) return true;
            await sleep(100);
        }
        return pattern.test(output);
    };

    let pass = false, message = "";
    try {
        const records = () => parseRecords(output);

        let count = 0, tLast = Date.now(), tStart = Date.now(), tReport = Date.now();
        while (!exited) {
            await sleep(1000);
            let n = records().length;
            if (n != count) {
                count = n;
                tLast = Date.now();
            }
            if (options.verbose && Date.now() - tReport >= 15000) {
                console.log(`    ${count} of ${expected.length} records`);
                tReport = Date.now();
            }
            if (count >= expected.length) {
                await sleep(2000);      // let the last record (and test386's return to real mode) finish
                break;
            }
            if (Date.now() - tLast > STALL_MS || Date.now() - tStart > TIMEOUT_MS) break;
        }
        if (exited) throw new Error("pc.js exited unexpectedly");

        /*
         * Stop the CPU; the debugger then displays the registers and the current instruction.
         */
        let stopAt = output.length;
        await type("\x04");
        if (!await waitFor(/>> $/, 10000)) {
            throw new Error("the CPU could not be stopped");
        }
        let debugOutput = output.slice(stopAt);
        let actual = parseRecords(output.slice(0, stopAt));

        let mismatch = -1;
        for (let i = 0; i < expected.length; i++) {
            if (actual[i] !== expected[i]) {
                mismatch = i;
                break;
            }
        }
        let match = debugOutput.match(/^&F000:([0-9A-F]{4}) 74FE\s+JZ\s+([0-9A-F]{4})/m);
        let spinning = !!(match && match[1] == match[2]);
        let lastInstruction = (debugOutput.match(/^[#&]?[0-9A-F]{4}:[0-9A-F]{4,8} .*$/m) || ["(unknown)"])[0].replace(/\s+/g, ' ');
        let errorOffset = getErrorOffset(root);
        let stopped = lastInstruction.match(/^[#&]?[0-9A-F]{4}:([0-9A-F]{4,8}) /);
        if (errorOffset >= 0 && stopped && parseInt(stopped[1], 16) == errorOffset) {
            lastInstruction += " (test386's \"error\" loop, which it enters when a test fails)";
        }

        if (mismatch >= 0) {
            message = `record ${mismatch + 1} of ${expected.length} differs:\n` +
                      `      expected: ${expected[mismatch]}\n` +
                      `      actual:   ${actual[mismatch] === undefined? "(no more records)" : actual[mismatch]}\n` +
                      `      CPU stopped at ${lastInstruction}`;
        } else if (actual.length > expected.length) {
            message = `${actual.length - expected.length} unexpected extra record(s), starting with: ${actual[expected.length]}`;
        } else if (!spinning) {
            message = `all ${expected.length} records match, but the CPU did not end at "spin"; it stopped at ${lastInstruction}`;
        } else {
            pass = true;
            message = `all ${expected.length} records match, and the CPU ended at "spin" (${lastInstruction})`;
        }
    }
    catch (err) {
        message = err.message;
    }
    finally {
        /*
         * We kill pc.js instead of quitting, because quitting would try to save machine state.
         */
        child.kill("SIGKILL");
        fs.writeFileSync(logFile, output.split('\n').filter((line) => !/Copyright/.test(line)).join('\n'));
    }
    return { pass, message, log: logFile };
}
