#!/usr/bin/env node
/**
 * @fileoverview Generates the XML soft keyboards of PCx86 machines from their JSON layouts
 * @author Jeff Parsons <Jeff@pcjs.org>
 * @copyright © 2012-2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * This file is part of PCjs, a computer emulation software project at <https://www.pcjs.org>.
 *
 * PCx86 machines defined by JSON files (see _includes/machine.html) draw their soft keyboards from the layouts in
 * machines/pcx86/ibm/keyboard (eg, us83.json and us83-mobile.json), while machines defined by XML files refer to
 * XML keyboard files (eg, us83-softkeys.xml), which this script writes from the same layouts, so that both kinds of
 * machines have the same keyboards.  Each file in SOFTKEYS below lists its layouts and any extra key combination
 * buttons; to change a keyboard, change its layouts (or the table) and run:
 *
 *      node tools/misc/softkeys.js
 *
 * which rewrites every XML keyboard file that's out of date, or:
 *
 *      node tools/misc/softkeys.js --check
 *
 * which writes nothing, and exits with a non-zero status if any file is out of date.
 *
 * Every XML keyboard file has the same parts, in the order KeyboardX86.setBinding() expects (it finds a soft keyboard
 * as the next element after the container of the "Keys" button, and the mobile keyboard after that):
 *
 *   1) a container, on the right, with the "Keys" button;
 *   2) the soft keyboard, whose keys are positioned and sized in percentages of the keyboard (see .pcjs-soft-keyboard
 *      in machines/pcx86/xsl/components.css), with an optional class for each key (eg, "mod");
 *   3) the mobile soft keyboard, whose keys are positioned in pixels and percentages;
 *   4) a container of key combination buttons (eg, Ctrl-Alt-Del), which components.css displays only while a soft
 *      keyboard is displayed.
 *
 * A layout's labels are HTML (eg, "&lt;<br>,"), so each label's <br> elements are written as <br/>, and any entity
 * other than XML's own (eg, &nbsp;) is an error.  A key named "undefined", or with an empty label, is a blank key.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const KEYBOARD_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../machines/pcx86/ibm/keyboard");

/*
 * The XML keyboard files, each with its model, its layouts (in KEYBOARD_DIR), and any key combination buttons
 * (as [binding, label] pairs) to list before Ctrl-Alt-Del, in addition to Ctrl-Break and Ctrl-Pause.
 */
const SOFTKEYS = [
    {
        file: "us83-softkeys.xml",
        model: "us83",
        layout: "us83.json",
        mobile: "us83-mobile.json"
    },
    {
        file: "us84-softkeys.xml",
        model: "us84",
        layout: "us84.json",
        mobile: "us84-mobile.json"
    },
    {
        file: "us84-softkeys-debugger.xml",
        model: "us84",
        layout: "us84.json",
        mobile: "us84-mobile.json",
        buttons: [["ctrl-alt-sys-req", "Ctrl-Alt-SysReq"]]
    },
    {
        file: "us101-softkeys.xml",
        model: "us101",
        layout: "us101.json",
        mobile: "us101-mobile.json",
        aspectRatio: "23.5 / 6.2",
        mobileHeight: "336px",
        buttons: [["ctrl-alt-sys-req", "Ctrl-Alt-SysReq"]]
    }
];

const KEY_BUTTONS_BEFORE = [["ctrl-break", "Ctrl-Break"], ["ctrl-pause", "Ctrl-Pause"]];
const KEY_BUTTONS_AFTER = [["ctrl-alt-del", "Ctrl-Alt-Del"]];

/**
 * readLayout(file)
 *
 * Reads a layout, returning its keys in the order they're listed in the file (which JSON.parse() doesn't preserve for
 * keys like "0" through "9"), as [name, key] pairs.
 *
 * @param {string} file
 * @returns {Array}
 */
function readLayout(file)
{
    let text = fs.readFileSync(path.join(KEYBOARD_DIR, file), "utf8");
    let layout = JSON.parse(text);
    let names = [], match, re = /^ {2}("(?:[^"\\]|\\.)*")\s*:/gm;
    while ((match = re.exec(text))) names.push(JSON.parse(match[1]));
    if (names.length != Object.keys(layout).length || names.some((name) => !(name in layout))) {
        names = Object.keys(layout);
    }
    return names.map((name) => [name, layout[name]]);
}

/**
 * escapeAttr(s)
 *
 * @param {string} s
 * @returns {string}
 */
function escapeAttr(s)
{
    return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * convertLabel(label, file, name)
 *
 * @param {string} label (HTML)
 * @param {string} file (for errors)
 * @param {string} name (for errors)
 * @returns {string} (XML)
 */
function convertLabel(label, file, name)
{
    let xml = label.replace(/<br\s*\/?>/gi, "<br/>");
    let bad = xml.replace(/<br\/>/g, "").match(/<|&(?!(amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-f]+);)/i);
    if (bad) throw new Error(`${file}: key "${name}" has a label that isn't valid XML: ${label}`);
    return xml;
}

/**
 * genKeys(keys, file, fPercent)
 *
 * @param {Array} keys (from readLayout)
 * @param {string} file (for errors)
 * @param {boolean} fPercent (true if heights are sizes of the key's container, as percentages of the keyboard)
 * @returns {string}
 */
function genKeys(keys, file, fPercent)
{
    let xml = "";
    for (let [name, key] of keys) {
        let binding = (name == "undefined"? "" : name);
        let attrs = ` binding="${escapeAttr(binding)}"`;
        if (key.class) attrs += ` class="${escapeAttr(key.class)}"`;
        attrs += ` top="${key.top}" left="${key.left}" width="${key.width}"`;
        if (key.height) attrs += fPercent? ` style="height:${key.height};"` : ` height="${key.height}"`;
        let label = convertLabel(key.label || "", file, name);
        xml += label? `\t\t<control type="key"${attrs}>${label}</control>\n` : `\t\t<control type="key"${attrs}/>\n`;
    }
    return xml;
}

/**
 * genButtons(buttons)
 *
 * @param {Array} buttons ([binding, label] pairs)
 * @returns {string}
 */
function genButtons(buttons)
{
    return buttons.map(([binding, label]) => `\t\t<control type="button" binding="${binding}" padLeft="8px" padBottom="8px">${label}</control>\n`).join("");
}

/**
 * genSoftKeys(softkeys)
 *
 * @param {Object} softkeys (an entry from SOFTKEYS)
 * @returns {string}
 */
function genSoftKeys(softkeys)
{
    let keys = readLayout(softkeys.layout), mobileKeys = readLayout(softkeys.mobile);
    let aspect = softkeys.aspectRatio? `aspect-ratio:${softkeys.aspectRatio};` : "";
    return `<keyboard id="keyboard" model="${softkeys.model}" style="pointer-events:none;">\n` +
        `\t<!-- generated by tools/misc/softkeys.js from ${softkeys.layout} and ${softkeys.mobile} (change those instead) -->\n` +
        `\t<control type="container" pos="right" style="pointer-events:auto;">\n` +
        `\t\t<control type="button" binding="keyboard" padLeft="8px" padRight="8px" padBottom="8px">Keys</control>\n` +
        `\t</control>\n` +
        `\t<control class="soft-keyboard pcjs-soft-keyboard" type="container" pos="center" style="width:calc(100% - 16px);max-width:900px;display:none;pointer-events:auto;${aspect}">\n` +
        genKeys(keys, softkeys.layout, true) +
        `\t</control>\n` +
        `\t<control class="soft-keyboard-mobile" type="container" height="${softkeys.mobileHeight || "252px"}" pos="center" style="max-width:680px;display:none;pointer-events:auto;" padding="8px">\n` +
        genKeys(mobileKeys, softkeys.mobile, false) +
        `\t</control>\n` +
        `\t<control class="pcjs-key-buttons" type="container" pos="center" style="width:calc(100% - 16px);pointer-events:auto;">\n` +
        genButtons(KEY_BUTTONS_BEFORE.concat(softkeys.buttons || [], KEY_BUTTONS_AFTER)) +
        `\t</control>\n` +
        `</keyboard>\n`;
}

/**
 * main(argv)
 *
 * @param {Array.<string>} argv
 */
function main(argv)
{
    let fCheck = argv.includes("--check"), nStale = 0;
    for (let softkeys of SOFTKEYS) {
        let file = path.join(KEYBOARD_DIR, softkeys.file);
        let xml = genSoftKeys(softkeys);
        let old = fs.existsSync(file)? fs.readFileSync(file, "utf8") : "";
        if (xml == old) {
            console.log(`${softkeys.file}: up to date`);
            continue;
        }
        nStale++;
        if (fCheck) {
            console.log(`${softkeys.file}: out of date`);
        } else {
            fs.writeFileSync(file, xml);
            console.log(`${softkeys.file}: updated`);
        }
    }
    if (fCheck && nStale) process.exit(1);
}

try {
    main(process.argv.slice(2));
} catch (err) {
    console.error(err.message);
    process.exit(1);
}
