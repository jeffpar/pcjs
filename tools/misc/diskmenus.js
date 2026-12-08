#!/usr/bin/env node
/**
 * @fileoverview Writes the tiered diskette lists that PCx86 FDCs load
 * @author Jeff Parsons <Jeff@pcjs.org>
 * @copyright © 2012-2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * This file is part of PCjs, a computer emulation software project at <https://www.pcjs.org>.
 *
 * Usage: node tools/misc/diskmenus.js
 *
 * Divides the diskette library (machines/pcx86/library.json, which "gulp combine" writes from the diskette
 * collections) into the lists that machines/pcx86/diskettes.json names as its menus (see DiskMenu in
 * machines/pcx86/modules/v2/diskmenu.js), one for each of the TIERS below, in machines/pcx86/diskettes: a tier with
 * groups is a list of menus (eg, diskettes/dos.json, whose menus are diskettes/dos/compaq.json, etc), and a group
 * can have groups of its own.  Each list keeps the library's structure (categories, versions, and media), so every
 * diskette keeps its path.
 *
 * Each diskette goes in the first tier whose test it passes (or else the last tier, "Miscellaneous"), and then in the
 * first of that tier's groups whose test it passes; a group whose test is null gets the tier's remaining diskettes,
 * and any that are left are listed in the tier itself.  A test is passed the diskette's category path (eg,
 * "sys/dos/ibm"), its version (eg, "2.00"), and its media title (eg, "PC DOS 2.00 (Disk 1)").
 *
 * The "PC-SIG Library" tier is a list of menus, one for each hundred disks of the PC-SIG library
 * (/disks/pcsigdisks/pcx86/diskettes.json), each selecting its disks from that library (see "@select" in DiskMenu),
 * which is loaded only when one of them is opened; it's rewritten only if the library is available.
 *
 * No private diskette is ever listed: the library combines only the public collections, and any item that's marked
 * "@localonly" or whose "@link" or "@diskette" mentions "private" is left out of every list (and reported).
 */

import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LIBRARY = path.join(ROOT, "machines/pcx86/library.json");
const MENUS = path.join(ROOT, "machines/pcx86/diskettes.json");
const MENUS_DIR = path.join(ROOT, "machines/pcx86/diskettes");
const PCSIG = path.join(ROOT, "disks/pcsigdisks/pcx86/diskettes.json");
const PCSIG_URL = "/disks/pcsigdisks/pcx86/diskettes.json";

const under = (prefix) => (p) => p == prefix || p.startsWith(prefix + "/");
const any = (...prefixes) => (p) => prefixes.some((prefix) => under(prefix)(p));
const issue = (t) => +(t.match(/#(\d+)/) || [0, 0])[1];
const volume = (t) => +(t.match(/Vol\. (\d+) No/) || [0, 0])[1];

let volumes = [];
for (let v = 6; v <= 14; v++) {
    volumes.push(["Volume " + v + " (" + (1981 + v) + ")", "volume-" + String(v).padStart(2, "0"), (p, v2, t) => volume(t) == v]);
}
volumes.push(["Miscellaneous", "misc", null]);

/**
 * Each tier (or group) is [title, file, test, groups]: file is the name of its list (without ".json"), and test is
 * a function(path, version, title), or null for the remaining diskettes.
 */
const TIERS = [
    ["DOS", "dos", any("sys/dos", "sys/ext"), [
        ["COMPAQ DOS", "compaq", under("sys/dos/compaq")],
        ["DR DOS", "dr-dos", under("sys/dos/dresearch")],
        ["MS-DOS", "ms-dos", under("sys/dos/microsoft")],
        ["PC DOS", "pc-dos", under("sys/dos/ibm")],
        ["Miscellaneous", "misc", null]
    ]],
    ["OS/2", "os2", under("sys/os2"), [
        ["IBM OS/2", "ibm", under("sys/os2/ibm")],
        ["MS OS/2", "microsoft", under("sys/os2/microsoft")],
        ["Miscellaneous", "misc", null]
    ]],
    ["Windows", "windows", any("sys/windows", "dev/windows"), [
        ["Windows 1.0x", "windows-1", (p, v) => p == "sys/windows" && v[0] == "1"],
        ["Windows 2.x", "windows-2", (p, v) => p == "sys/windows" && v[0] == "2"],
        ["Windows 3.x", "windows-3", (p, v) => p == "sys/windows" && v[0] == "3"],
        ["Windows 95", "windows-95", (p, v) => p == "sys/windows" && v.startsWith("win95")]
    ]],
    ["UNIX", "unix", under("sys/unix"), [
        ["IBM PC/IX", "ibm-pcix", under("sys/unix/ibm/pcix")],
        ["IBM XENIX", "ibm-xenix", under("sys/unix/ibm/xenix")],
        ["Microport", "microport", under("sys/unix/microport")],
        ["MINIX", "minix", under("sys/unix/minix")],
        ["QNX", "qnx", under("sys/unix/qnx")],
        ["SCO XENIX 8086", "sco-xenix-8086", under("sys/unix/sco/xenix/086")],
        ["SCO XENIX 286", "sco-xenix-286", under("sys/unix/sco/xenix/286")],
        ["SCO XENIX 386", "sco-xenix-386", under("sys/unix/sco/xenix/386")]
    ]],
    ["CP/M-86 and p-System", "cpm-psystem", any("sys/cpm", "sys/ucsd")],
    ["Languages", "languages", under("lang"), [
        ["Assembly Language", "assembly", any("lang/microsoft/masm", "lang/ibm/masm")],
        ["BASIC", "basic", any("lang/microsoft/basic", "lang/ibm/basic", "lang/other/ratbas")],
        ["C", "c", under("lang/microsoft/c"), [
            ["Microsoft C 1.03-3.00", "c-1", (p, v) => v < "4"],
            ["Microsoft C 4.00", "c-4", (p, v) => v == "4.00"],
            ["Microsoft C 5.00", "c-5", (p, v) => v == "5.00"],
            ["Microsoft C 5.10", "c-5.1", (p, v) => v == "5.10"],
            ["Microsoft C 5.10 for OS/2", "c-5.1-os2", (p, v) => v == "5.10-os2"],
            ["Microsoft C 6.00a", "c-6", (p, v) => v == "6.00a"],
            ["Microsoft C 7.00", "c-7", (p, v) => v == "7.00"],
            ["Microsoft QuickC for Windows", "quickc-windows", (p, v) => v == "qcwin"]
        ]],
        ["COBOL and FORTRAN", "cobol-fortran", any("lang/microsoft/cobol", "lang/ibm/cobol", "lang/microsoft/fortran", "lang/ibm/fortran")],
        ["Pascal", "pascal", (p) => /^lang\/[^/]+\/pascal(\/|$)/.test(p)],
        ["Miscellaneous", "misc", null]
    ]],
    ["SDKs", "sdks", under("sdk"), [
        ["OS/2 SDKs", "os2", under("sdk/os2")],
        ["Windows SDKs", "windows", under("sdk/windows")],
        ["Miscellaneous", "misc", null]
    ]],
    ["Applications", "applications", under("app"), [
        ["dBASE", "dbase", any("app/other/dbase2", "app/other/dbase3")],
        ["Lotus 1-2-3", "lotus-123", under("app/lotus/123")],
        ["Microsoft Excel", "excel", under("app/microsoft/excel")],
        ["Microsoft Word", "word", any("app/microsoft/word", "app/microsoft/winword")],
        ["Multiplan", "multiplan", any("app/microsoft/multiplan", "app/ibm/multiplan")],
        ["WordStar", "wordstar", under("app/other/wordstar")],
        ["Miscellaneous", "misc", null]
    ]],
    ["Utilities", "utilities", under("util"), [
        ["Norton Utilities", "norton", under("util/norton")],
        ["Miscellaneous", "misc", null]
    ]],
    ["Games", "games", under("game")],
    ["Hardware and Diagnostics", "hardware", any("dev", "diag", "demo", "test"), [
        ["COMPAQ Diagnostics", "compaq-diagnostics", under("diag/compaq")],
        ["IBM Diagnostics", "ibm-diagnostics", under("diag/ibm")],
        ["IBM Demos", "ibm-demos", under("demo")],
        ["Mouse Drivers", "mouse", under("dev/mouse")],
        ["ROM BIOS Sources", "rom", under("dev/rom")],
        ["Miscellaneous", "misc", null]
    ]],
    ["Big Blue Disk", "big-blue-disk", (p, v) => p == "sw/magazines" && v == "bbd", [
        ["Issues #1-#20", "issues-01", (p, v, t) => issue(t) <= 20],
        ["Issues #21-#40", "issues-21", (p, v, t) => issue(t) <= 40],
        ["Issues #41-#60", "issues-41", (p, v, t) => issue(t) <= 60],
        ["Issues #61-#80", "issues-61", (p, v, t) => issue(t) <= 80],
        ["Issues #81-#90", "issues-81", null]
    ]],
    ["Magazines", "magazines", under("sw/magazines"), [
        ["PC Disk Magazine", "pc-disk-magazine", (p, v) => v == "pcdm"],
        ["PC Magazine", "pc-magazine", (p, v) => v == "pcm", volumes],
        ["PC Tech Journal", "pc-tech-journal", (p, v) => v == "pctj"]
    ]],
    ["Shareware", "shareware", under("sw")],
    ["PCjs Archives", "pcjs-archives", under("pcjs")],
    ["PC-SIG Library", "pc-sig", "pc-sig"],
    ["Empty Diskettes", "empty", under("empty")],
    ["Miscellaneous", "misc", null]
];

/**
 * forEachItem(library, fn, keys)
 *
 * Calls fn(item, path, version) for every media item in the library.
 */
function forEachItem(library, fn, keys = [])
{
    for (let key in library) {
        let node = library[key];
        if (key == '@products') {
            for (let product in node) forEachItem(node[product], fn, keys.concat(product));
        } else if (key == '@versions') {
            for (let version in node) {
                let media = node[version] && node[version]['@media'];
                if (Array.isArray(media)) media.forEach((item) => fn(item, keys.join('/'), version));
            }
        } else if (key[0] != '@' && node && typeof node == "object") {
            forEachItem(node, fn, keys.concat(key));
        }
    }
}

/**
 * filterLibrary(library, keep)
 *
 * Returns a copy of the library with only the media items that keep(item) returns true for (and only the
 * categories, products, and versions that still have media), keeping every "@" property along the way.
 */
function filterLibrary(library, keep)
{
    let copy = {}, fKept = false;
    for (let key in library) {
        let node = library[key];
        if (key == '@products' || key == '@versions') {
            let selected = {};
            for (let k in node) {
                let child = node[k];
                if (!child || typeof child != "object") continue;
                if (key == '@products') {
                    child = filterLibrary(child, keep);
                    if (!child) continue;
                } else {
                    let media = (child['@media'] || []).filter(keep);
                    if (!media.length) continue;
                    child = Object.assign({}, child, {'@media': media});
                }
                selected[k] = child;
            }
            if (Object.keys(selected).length) {
                copy[key] = selected;
                fKept = true;
            }
        } else if (key[0] == '@') {
            copy[key] = node;
        } else if (node && typeof node == "object") {
            let child = filterLibrary(node, keep);
            if (child) {
                copy[key] = child;
                fKept = true;
            }
        }
    }
    return fKept? copy : null;
}

/**
 * assign(items, groups, prefix, owner)
 *
 * Assigns each of the items (each {item, path, version, title}) to the first of the groups whose test it passes,
 * recursively, recording each item's list (its file path, relative to MENUS_DIR, without ".json") in owner;
 * returns the items that no group took.
 */
function assign(items, groups, prefix, owner)
{
    let remaining = items;
    for (let [title, file, test, subgroups] of groups) {
        if (test == "pc-sig") continue;
        let taken = [], left = [];
        for (let entry of remaining) {
            (test == null || test(entry.path, entry.version, entry.title)? taken : left).push(entry);
        }
        remaining = left;
        let name = prefix + file;
        if (subgroups) taken = assign(taken, subgroups, name + "/", owner);
        for (let entry of taken) owner.set(entry.item, name);
    }
    return remaining;
}

/**
 * writeLists(library, groups, prefix, owner, lists, skipped)
 *
 * Adds the lists for the groups (and their groups) to lists (a Map of relative file names to data), leaving out
 * the skipped (private) items, and returns the "@menus" object for them.
 */
function writeLists(library, groups, prefix, owner, lists, skipped)
{
    let menus = {};
    for (let [title, file, test, subgroups] of groups) {
        let name = prefix + file;
        if (test == "pc-sig") {
            menus[title] = name + ".json";
            lists.set(name, pcsigMenus());
            continue;
        }
        let data = filterLibrary(library, (item) => owner.get(item) == name && !skipped.has(item)) || {};
        if (subgroups) {
            let submenus = writeLists(library, subgroups, name + "/", owner, lists, skipped);
            if (!Object.keys(submenus).length) continue;
            data = Object.assign({"@menus": submenus}, data);
        } else if (!Object.keys(data).length) {
            continue;
        }
        menus[title] = (prefix? prefix.replace(/^.*?([^/]*\/)$/, "$1") : "") + file + ".json";
        lists.set(name, data);
    }
    return menus;
}

/**
 * pcsigMenus()
 *
 * Returns the PC-SIG Library's list of menus, one for each hundred disks (eg, "Disks 0001-0099"), or the current
 * list, if the PC-SIG library isn't available.
 */
function pcsigMenus()
{
    if (!fs.existsSync(PCSIG)) {
        let file = path.join(MENUS_DIR, "pc-sig.json");
        if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
        throw new Error("unable to find " + PCSIG);
    }
    let pcsig = JSON.parse(fs.readFileSync(PCSIG, "utf8"))['sw']['misc']['pcsig'];
    let menus = {};
    for (let range in pcsig) {
        if (range[0] == '@') continue;
        let groups = {};
        for (let key in pcsig[range]['@versions']) {
            if (key[0] != '@') (groups[key.slice(0, 6)] = groups[key.slice(0, 6)] || []).push(key.slice(4));
        }
        for (let group in groups) {
            let disks = groups[group];
            menus["Disks " + disks[0] + "-" + disks[disks.length - 1]] = {
                "@menu": PCSIG_URL,
                "@select": "sw/misc/pcsig/" + range + "/" + group + "*",
                "@prefix": "/disks/pcsigdisks/pcx86/sw/misc/pcsig/" + range + "/" + group
            };
        }
    }
    return {"@menus": menus};
}

/**
 * writeMenus()
 *
 * Writes diskettes.json and the lists in the diskettes folder (replacing any that were there).
 */
export function writeMenus()
{
    let library = JSON.parse(fs.readFileSync(LIBRARY, "utf8"));
    let items = [], skipped = new Set();
    forEachItem(library, (item, path, version) => {
        if (item['@localonly'] || /private/i.test((item['@link'] || "") + " " + (item['@diskette'] || ""))) {
            skipped.add(item);
            console.log("skipping private diskette: " + (item['@title'] || item['@diskette']));
            return;
        }
        items.push({item, path, version, title: item['@title'] || ""});
    });
    let owner = new Map();
    let remaining = assign(items, TIERS, "", owner);
    if (remaining.length) throw new Error(remaining.length + " diskettes in no tier");
    let lists = new Map();
    let menus = writeLists(library, TIERS, "", owner, lists, skipped);
    let count = 0;
    for (let data of lists.values()) {
        let disks = 0;
        forEachItem(data, () => disks++);
        count += disks;
    }
    if (count != items.length) throw new Error("listed " + count + " of " + items.length + " diskettes");
    fs.rmSync(MENUS_DIR, {recursive: true, force: true});
    for (let [name, data] of lists) {
        let file = path.join(MENUS_DIR, name + ".json");
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, JSON.stringify(data, null, "\t") + "\n");
    }
    fs.writeFileSync(MENUS, JSON.stringify({"@menus": Object.fromEntries(
        Object.entries(menus).map(([title, file]) => [title, "diskettes/" + file]))}, null, "\t") + "\n");
    console.log("wrote " + count + " diskettes in " + lists.size + " lists to " + path.relative(ROOT, MENUS_DIR));
}

if (process.argv[1] && import.meta.url == pathToFileURL(process.argv[1]).href) writeMenus();
