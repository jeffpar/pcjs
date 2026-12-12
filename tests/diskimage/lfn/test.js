/**
 * @fileoverview Tests long filename (LFN) support in disk images built by diskimage.js
 * @author Jeff Parsons (based on the original LFN unit tests by @petergeneric in tools/diskimage/test-lfn.js)
 * @copyright © 2012-2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * The unit tests exercise the LFN helpers in DiskInfo directly, and the integration tests build disk images
 * from a directory of files with diskimage.js, with and without --lfn, and then examine those images with an
 * independent FAT12 directory parser that reassembles LFN entries and verifies their checksums.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import Device from "../../../machines/modules/v3/device.js";
import DiskInfo from "../../../machines/pcx86/modules/v3/diskinfo.js";

export const name = "diskimage/lfn";
export const description = "long filename (LFN) support in disk images built by diskimage.js";

/**
 * Checker
 *
 * Collects the results of individual checks, so that a test can report every failure, not just the first.
 */
class Checker {
    constructor() {
        this.lines = [];
        this.passed = 0;
        this.failed = 0;
    }
    check(condition, message) {
        if (condition) {
            this.passed++;
            this.lines.push("PASS: " + message);
        } else {
            this.failed++;
            this.lines.push("FAIL: " + message);
        }
        return condition;
    }
    equal(actual, expected, message) {
        return this.check(actual === expected, `${message} (got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)})`);
    }
}

let device = null;

/**
 * newDiskInfo(fLFN)
 *
 * @param {boolean} fLFN
 * @returns {DiskInfo}
 */
function newDiskInfo(fLFN)
{
    if (!device) device = new Device("node");
    let di = new DiskInfo(device);
    di.fLFN = fLFN;
    return di;
}

/**
 * testUnits(t)
 *
 * @param {Checker} t
 */
function testUnits(t)
{
    let di = newDiskInfo(true);

    /*
     * needsLFN()
     */
    for (let s of ["FILE.TXT", "README.MD", "12345678.123", "A", "TEST", ".", ".."]) {
        t.check(!di.needsLFN(s), `needsLFN("${s}") is false`);
    }
    for (let s of ["longfilename.txt", "file.text", "My File.txt", "file.TXT", "FILE.txt", "test+file.txt", "file[1].txt", "A.B.C", "café.txt"]) {
        t.check(di.needsLFN(s), `needsLFN("${s}") is true`);
    }

    /*
     * getLFNEntryCount() (13 UTF-16 code units per entry, and nothing for names that are too long)
     */
    t.equal(di.getLFNEntryCount("FILE.TXT"), 0, "getLFNEntryCount for an 8.3 name");
    t.equal(di.getLFNEntryCount("abcdefghi.txt"), 1, "getLFNEntryCount for 13 characters");
    t.equal(di.getLFNEntryCount("abcdefghij.txt"), 2, "getLFNEntryCount for 14 characters");
    t.equal(di.getLFNEntryCount("a".repeat(26)), 2, "getLFNEntryCount for 26 characters");
    t.equal(di.getLFNEntryCount("a".repeat(27)), 3, "getLFNEntryCount for 27 characters");
    t.equal(di.getLFNEntryCount("a".repeat(255)), 20, "getLFNEntryCount for 255 characters");
    t.equal(di.getLFNEntryCount("a".repeat(256)), 0, "getLFNEntryCount for 256 characters");

    /*
     * getTotalDirEntries(), which must count LFN entries only when LFN support is enabled, and never for labels
     */
    let aFileData = [
        {name: "MYLABEL", attr: DiskInfo.ATTR.VOLUME},
        {name: "FILE.TXT", attr: 0},
        {name: "longfilename.txt", attr: 0},
        {name: "My Document.doc", attr: 0}
    ];
    t.equal(newDiskInfo(false).getTotalDirEntries(aFileData), 4, "getTotalDirEntries without LFN support");
    t.equal(di.getTotalDirEntries(aFileData), 8, "getTotalDirEntries with LFN support");

    /*
     * buildShortName(), both without LFN support (unchanged) and with it (Windows-style aliases)
     */
    t.equal(di.buildShortName("A Tale Of Two Cities.txt"), "A TALE O.TXT", "short name without LFN support");
    let aliases = [
        ["A Tale Of Two Cities.txt", 0, "ATALEO~1.TXT"],
        ["A Tale Of Two Cities.txt", 1, "ATALEO~2.TXT"],
        ["readme.txt", 0, "README.TXT"],
        ["readme.txt", 1, "README~1.TXT"],
        ["My Document.doc", 0, "MYDOCU~1.DOC"],
        ["file.text", 0, "FILE~1.TEX"],
        ["A.B.C", 0, "AB~1.C"],
        [".hidden", 0, "HIDDEN~1"],
        ["test+file.txt", 0, "TEST_F~1.TXT"],
        ["café.txt", 0, "CAF_~1.TXT"]
    ];
    for (let [sFile, uniqueID, sExpected] of aliases) {
        t.equal(di.buildShortName(sFile, false, uniqueID, "utf8", true), sExpected, `alias for "${sFile}" (uniqueID ${uniqueID})`);
    }

    /*
     * buildLFNChecksum(), which must match the 11 bytes that buildDirEntry() stores for the short name
     */
    t.equal(di.buildLFNChecksum("A TALE O.TXT"), 127, "checksum of A TALE O.TXT");
    for (let sShort of ["ATALEO~1.TXT", "README.TXT", "HIDDEN~1", ".HID"]) {
        let ab = [];
        di.buildDirEntry(ab, 0, sShort, 0, DiskInfo.ATTR.ARCHIVE, null, 0);
        t.equal(di.buildLFNChecksum(sShort), lfnChecksum(ab, 0), `checksum of ${sShort} matches its directory entry`);
    }

    /*
     * buildLFNEntries()
     */
    let ab = new Array(96).fill(0);
    let cb = di.buildLFNEntries(ab, 0, "A Tale Of Two Cities.txt", "ATALEO~1.TXT");
    t.equal(cb, 64, "buildLFNEntries size for 24 characters");
    t.equal(ab[0], 0x42, "first LFN entry has ordinal 2 and the last-entry flag");
    t.equal(ab[32], 0x01, "second LFN entry has ordinal 1");
    t.check(ab[11] == DiskInfo.ATTR.LFN && ab[32 + 11] == DiskInfo.ATTR.LFN, "LFN entries have attribute 0x0F");
    t.check(ab[13] == ab[32 + 13] && ab[13] == di.buildLFNChecksum("ATALEO~1.TXT"), "LFN entries have the short name's checksum");
    t.equal(getLFNChars(ab, 32) + getLFNChars(ab, 0), "A Tale Of Two Cities.txt\u0000￿", "LFN characters, terminator, and padding");
    ab = new Array(32).fill(0);
    di.buildLFNEntries(ab, 0, "abcdefghi.txt", "ABCDEF~1.TXT");
    t.equal(getLFNChars(ab, 0), "abcdefghi.txt", "LFN of exactly 13 characters has no terminator");
}

/**
 * lfnChecksum(ab, off)
 *
 * @param {Array.<number>|Buffer} ab
 * @param {number} off (of a short directory entry)
 * @returns {number}
 */
function lfnChecksum(ab, off)
{
    let sum = 0;
    for (let i = 0; i < 11; i++) {
        sum = (((sum & 1) << 7) + (sum >> 1) + (ab[off + i] & 0xff)) & 0xff;
    }
    return sum;
}

/**
 * getLFNChars(ab, off)
 *
 * @param {Array.<number>|Buffer} ab
 * @param {number} off (of an LFN directory entry)
 * @returns {string} (all 13 UTF-16 code units in the entry, including any terminator and padding)
 */
function getLFNChars(ab, off)
{
    let s = "";
    for (let i of [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30]) {
        s += String.fromCharCode(ab[off + i] | (ab[off + i + 1] << 8));
    }
    return s;
}

/**
 * readFAT12(img)
 *
 * A minimal FAT12 reader (for unpartitioned diskette images) that is independent of DiskInfo.
 *
 * @param {Buffer} img
 * @returns {Object}
 */
function readFAT12(img)
{
    let vol = {
        cbSector: img.readUInt16LE(0x0B),
        cSectorsPerCluster: img[0x0D],
        cReserved: img.readUInt16LE(0x0E),
        cFATs: img[0x10],
        cRootEntries: img.readUInt16LE(0x11),
        cFATSectors: img.readUInt16LE(0x16)
    };
    vol.offFAT = vol.cReserved * vol.cbSector;
    vol.offRoot = vol.offFAT + vol.cFATs * vol.cFATSectors * vol.cbSector;
    vol.offData = vol.offRoot + vol.cRootEntries * 32;
    vol.cbCluster = vol.cSectorsPerCluster * vol.cbSector;
    vol.getNext = function(iCluster) {
        let off = vol.offFAT + ((iCluster * 3) >> 1);
        let w = img.readUInt16LE(off);
        return (iCluster & 1)? (w >> 4) : (w & 0xfff);
    };
    vol.readChain = function(iCluster) {
        let aChunks = [];
        while (iCluster >= 2 && iCluster < 0xff8) {
            let off = vol.offData + (iCluster - 2) * vol.cbCluster;
            aChunks.push(img.subarray(off, off + vol.cbCluster));
            iCluster = vol.getNext(iCluster);
        }
        return Buffer.concat(aChunks);
    };
    return vol;
}

/**
 * readDirEntries(ab, t, sDir)
 *
 * Returns the entries of a directory, reassembling the long name of every short entry preceded by a valid
 * chain of LFN entries, and recording (as check failures) any LFN entries that are malformed or orphaned.
 *
 * @param {Buffer} ab
 * @param {Checker} t
 * @param {string} sDir
 * @returns {{entries: Array.<Object>, cLFN: number}}
 */
function readDirEntries(ab, t, sDir)
{
    let entries = [], cLFN = 0, aParts = [], ordNext = 0, checksum = -1;
    for (let off = 0; off + 32 <= ab.length; off += 32) {
        let b = ab[off];
        if (b == 0x00) break;
        if (b == 0xE5) continue;
        let attr = ab[off + 11];
        if (attr == 0x0F) {
            cLFN++;
            let ord = b & 0x3F;
            if (b & 0x40) {
                if (ordNext) t.check(false, `${sDir}: LFN chain interrupted before ordinal ${ordNext}`);
                aParts = [];
                checksum = ab[off + 13];
            } else {
                t.check(ord == ordNext && ab[off + 13] == checksum, `${sDir}: LFN entry ${ord} is in sequence`);
            }
            aParts[ord - 1] = getLFNChars(ab, off);
            ordNext = ord - 1;
            continue;
        }
        let sName = ab.toString("latin1", off, off + 8).trimEnd();
        let sExt = ab.toString("latin1", off + 8, off + 11).trimEnd();
        let entry = {
            short: sName + (sExt? '.' + sExt : ""),
            attr,
            cluster: ab.readUInt16LE(off + 26),
            size: ab.readUInt32LE(off + 28)
        };
        if (aParts.length) {
            if (t.check(!ordNext && checksum == lfnChecksum(ab, off), `${sDir}: LFN entries for ${entry.short} have a matching checksum`)) {
                entry.long = aParts.join("").replace(/\u0000￿*$/, "");
            }
            aParts = [];
        }
        ordNext = 0;
        entries.push(entry);
    }
    return {entries, cLFN};
}

/**
 * buildImage(root, srcDir, imgFile, args)
 *
 * @param {string} root
 * @param {string} srcDir
 * @param {string} imgFile
 * @param {Array.<string>} args
 * @returns {{status: number, output: string}}
 */
function buildImage(root, srcDir, imgFile, args)
{
    /*
     * We pass paths relative to the root of the repository, because diskimage.js treats some absolute paths
     * specially (eg, any path beginning with "/private" is mapped to a private disk folder).
     */
    let result = spawnSync(process.execPath, ["tools/diskimage/diskimage.js", "--dir=" + path.relative(root, srcDir), "--output=" + path.relative(root, imgFile), "--overwrite", "--label=LFNTEST", ...args], {cwd: root, encoding: "utf8"});
    return {status: result.status, output: (result.stdout || "") + (result.stderr || "")};
}

/**
 * testImages(root, tmpDir, t)
 *
 * @param {string} root
 * @param {string} tmpDir
 * @param {Checker} t
 * @returns {string} (diskimage.js output)
 */
function testImages(root, tmpDir, t)
{
    let srcDir = path.join(tmpDir, "files");
    fs.rmSync(srcDir, {recursive: true, force: true});
    fs.mkdirSync(path.join(srcDir, "Long Folder Name"), {recursive: true});

    /*
     * The subdirectory gets enough long names to need more than one cluster, which verifies that the space
     * reserved for it (see calcFileSizes() and buildFAT()) agrees with the entries that buildDir() builds.
     */
    let rootFiles = ["SHORT.TXT", "A Tale Of Two Cities.txt", "A Tale Of Two Kingdoms.txt", "readme.txt", "abcdefghi.txt", "x".repeat(40) + ".dat"];
    let subFiles = [];
    for (let i = 1; i <= 24; i++) subFiles.push(`Chapter ${String(i).padStart(2, "0")} of a Long Story.txt`);
    let content = (sFile) => `Content of ${sFile}\r\n`;
    for (let sFile of rootFiles) fs.writeFileSync(path.join(srcDir, sFile), content(sFile));
    for (let sFile of subFiles) fs.writeFileSync(path.join(srcDir, "Long Folder Name", sFile), content(sFile));

    let output = "";
    for (let fLFN of [false, true]) {
        let sImage = fLFN? "lfn.img" : "nolfn.img";
        let imgFile = path.join(tmpDir, sImage);
        let result = buildImage(root, srcDir, imgFile, fLFN? ["--lfn"] : []);
        output += `diskimage.js ${fLFN? "--lfn" : "(no --lfn)"}:\n${result.output}\n`;
        if (!t.check(result.status === 0 && fs.existsSync(imgFile), `${sImage} was built`)) continue;

        let img = fs.readFileSync(imgFile);
        let vol = readFAT12(img);
        let rootDir = readDirEntries(img.subarray(vol.offRoot, vol.offData), t, sImage + " root");
        let files = rootDir.entries.filter((e) => !(e.attr & 0x08));
        let folder = files.find((e) => e.attr & 0x10);
        if (!t.check(!!folder, `${sImage}: root contains a subdirectory`)) continue;
        let subDir = readDirEntries(vol.readChain(folder.cluster), t, sImage + " subdirectory");
        let subEntries = subDir.entries.filter((e) => e.short != "." && e.short != "..");

        if (!fLFN) {
            t.equal(rootDir.cLFN + subDir.cLFN, 0, `${sImage}: no LFN entries without --lfn`);
            t.check(files.some((e) => e.short == "A TALE O.TXT"), `${sImage}: short names are unchanged without --lfn`);
            continue;
        }

        t.check(subDir.entries.length > vol.cbCluster / 32, `${sImage}: subdirectory spans more than one cluster`);
        let expected = new Map([...rootFiles, "Long Folder Name"].map((s) => [s, true]));
        for (let entry of files) {
            let sName = entry.long || entry.short;
            t.check(expected.delete(sName), `${sImage}: root contains "${sName}" (short name ${entry.short})`);
            if (entry.attr & 0x10) continue;
            let data = vol.readChain(entry.cluster).subarray(0, entry.size).toString("latin1");
            t.equal(data, content(sName), `${sImage}: contents of "${sName}"`);
        }
        t.equal(expected.size, 0, `${sImage}: every root file was found`);
        t.equal(files.find((e) => e.long == "A Tale Of Two Cities.txt")?.short, "ATALEO~1.TXT", `${sImage}: alias of first colliding name`);
        t.equal(files.find((e) => e.long == "A Tale Of Two Kingdoms.txt")?.short, "ATALEO~2.TXT", `${sImage}: alias of second colliding name`);
        t.equal(files.find((e) => e.long == "readme.txt")?.short, "README.TXT", `${sImage}: alias of a lower-case 8.3 name`);
        t.equal(files.find((e) => e.short == "SHORT.TXT")?.long, undefined, `${sImage}: no LFN entries for an 8.3 name`);
        t.equal(folder.long, "Long Folder Name", `${sImage}: long name of subdirectory`);
        t.equal(subEntries.length, subFiles.length, `${sImage}: subdirectory file count`);
        for (let sFile of subFiles) {
            let entry = subEntries.find((e) => e.long == sFile);
            if (t.check(!!entry, `${sImage}: subdirectory contains "${sFile}"`)) {
                let data = vol.readChain(entry.cluster).subarray(0, entry.size).toString("latin1");
                t.equal(data, content(sFile), `${sImage}: contents of "${sFile}"`);
            }
        }
    }
    return output;
}

/**
 * run(root, options)
 *
 * @param {string} root (of the repository)
 * @param {Object} options
 * @returns {Promise.<{pass: boolean, message: string, log: string}>}
 */
export async function run(root, options)
{
    let tmpDir = path.join(path.dirname(new URL(import.meta.url).pathname), "tmp");
    fs.mkdirSync(tmpDir, {recursive: true});
    let log = path.join(tmpDir, "test.log");

    let t = new Checker();
    testUnits(t);
    let output = testImages(root, tmpDir, t);

    fs.writeFileSync(log, t.lines.join("\n") + "\n\n" + output);
    if (options.verbose) console.log(t.lines.filter((line) => line.startsWith("FAIL")).join("\n"));
    let failures = t.lines.filter((line) => line.startsWith("FAIL"));
    return {
        pass: !t.failed,
        message: t.failed? `${t.failed} of ${t.passed + t.failed} checks failed, first: ${failures[0].slice(6)}` : `all ${t.passed} checks passed`,
        log
    };
}
