/**
 * @fileoverview File I/O Library
 * @author Jeff Parsons <Jeff@pcjs.org>
 * @copyright © 2012-2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * This file is part of PCjs, a computer emulation software project at <https://www.pcjs.org>.
 */

import { globals } from "../../machines/modules/v2/defines.js";
import DataBuffer from "../../machines/modules/v2/databuffer.js";
import { node }   from "./nodeapi.js";

await node.import("fs", "path");

/**
 * @class FileLib
 */
export default class FileLib {

    static rootDir = "";
    static homeDir = "";
    static localDisks = null;

    /**
     * getLocalPath(sFile)
     *
     * @param {string} sFile
     * @returns {string}
     */
    static getLocalPath(sFile)
    {
        /**
         * In addition to disk server paths, we had to add /machines (for diskette config files), /software
         * (for Markdown files containing supplementary copy-protection disk data), and /tools (for everything else).
         */
        let match = sFile.match(/^\/(disks\/|)(machines|software|tools|diskettes|gamedisks|miscdisks|harddisks|decdisks|pcsigdisks|cdroms|private)(\/.*)$/);
        if (match) {
            let subDir = "";
            if (match[2] != "machines" && match[2] != "software" && match[2] != "tools") {
                if (FileLib.localDisks !== false) subDir = "disks";
            }
            sFile = node.path.join(FileLib.rootDir, subDir, match[2], match[3]);
        }
        return sFile;
    }

    /**
     * readFileSync(sFile, encoding)
     *
     * @param {string} sFile
     * @param {string|null} [encoding]
     * @returns {DataBuffer|string|undefined}
     */
    static readFileSync(sFile, encoding = "utf8")
    {
        let data;
        if (sFile) {
            sFile = FileLib.getLocalPath(sFile);
            data = node.fs.readFileSync(sFile, encoding);
            if (!encoding) data = new DataBuffer(data);
        }
        return data;
    }

    /**
     * readRangeSync(sFile, offset, length)
     *
     * Reads length bytes at offset in the file (fewer if the file ends first), without reading the rest of it.
     *
     * @param {string} sFile
     * @param {number} offset
     * @param {number} length
     * @returns {ArrayBuffer}
     */
    static readRangeSync(sFile, offset, length)
    {
        let bytes = new Uint8Array(length);
        let fd = node.fs.openSync(FileLib.getLocalPath(sFile), "r");
        try {
            length = node.fs.readSync(fd, bytes, 0, length, offset);
        } finally {
            node.fs.closeSync(fd);
        }
        return bytes.buffer.slice(0, length);
    }

    /**
     * setRootDir(sRoot, sHome, fLocalDisks)
     *
     * @param {string} sRoot
     * @param {string} sHome
     * @param {boolean} [fLocalDisks] (true for local disks, false for remote disks, and null for "don't care")
     */
    static setRootDir(sRoot, sHome, fLocalDisks)
    {
        FileLib.rootDir = sRoot;
        FileLib.homeDir = sHome;
        globals.window['LOCALDISKS'] = FileLib.localDisks = fLocalDisks;
    }
}

globals.node.readFileSync = FileLib.readFileSync;
globals.node.readRangeSync = FileLib.readRangeSync;
