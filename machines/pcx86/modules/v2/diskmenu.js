/**
 * @fileoverview Implements the tiered diskette and disc lists of FDC and HDC components
 * @author Jeff Parsons <Jeff@pcjs.org>
 * @copyright © 2012-2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * This file is part of PCjs, a computer emulation software project at <https://www.pcjs.org>.
 */

import MESSAGE from "./message.js";
import JSONLib from "../../../modules/v2/jsonlib.js";
import WebLib from "../../../modules/v2/weblib.js";
import { globals } from "./defines.js";

/**
 * A disk list (eg, "/machines/pcx86/diskettes.json") is a JSON object that can contain any of:
 *
 *      "@menus": an object whose properties are the titles of other lists (menus), in the order they're listed,
 *      each of which is the URL of a list (relative to this one, unless it starts with "/" or a scheme), or an
 *      object with an "@menu" URL and optionally:
 *
 *          "@select": the part of the list to use (eg, "sw/misc/pcsig/0001-0999"; see JSONLib.selectLibrary())
 *          "@prefix": the start of the path of every disk in the list (eg, "/disks/pcsigdisks/"), which lets a
 *          search for a path skip the list (and avoid loading it) if the path doesn't start with it
 *
 *      "@files": the URL of the lists' file index (relative to this list, unless it starts with "/" or a scheme; see
 *      getFiles()), which only a top-level list should name
 *
 *      "path": "title" properties, one per disk (eg, "/disks/current/BASICDOS-360K.json": "BASIC-DOS 2.13")
 *
 *      library properties (categories, '@versions', '@media', etc), as in the original diskettes.json
 *
 A drop-down list (a <select> control) opens a panel (see openPanel()) in place of its own list, which shows the
 * menus of its top-level lists, and only one path through the menus is open at a time: clicking a menu opens it
 * (loading its list, if it hasn't been loaded yet) and closes any other, clicking an open menu closes it, and the
 * panel stays open until a disk is clicked.  An open menu's menus and disks are listed below it, indented.  A disk
 * that's mounted (or shown) opens the menus that contain it, and a search for a disk by path or name (eg, to
 * auto-mount it) checks the lists already loaded (eg, an <optgroup>'s), and then loads the others, in the order
 * they're listed, until it's found.
 *
 * The control's own options remain: "None" (value "") is listed first, followed by "Local Disk" or "Disc" ("?", which
 * tells the user to use "Choose File" and "Mount") and "Remote Disk" or "Disc" (any other value starting with "?",
 * which asks for a disk's URL), an <optgroup> becomes a menu that needs no loading (and replaces any menu with the
 * same title in the lists), and any other option is a disk listed after the top-level menus.  The control itself
 * keeps only those first options and the selected disk.
 */

/**
 * @typedef {Object} MenuNode
 * @property {number} id
 * @property {string} title
 * @property {string} url
 * @property {string} select
 * @property {string} prefix
 * @property {MenuNode|null} parent
 * @property {Array.<MenuNode>} menus
 * @property {Array.<Object>} disks (each with 'name' and 'path' properties)
 * @property {number} state (DiskMenu.UNLOADED, DiskMenu.LOADING, or DiskMenu.LOADED)
 * @property {Array.<function()>} waiters
 */

/**
 * @class DiskMenu
 * @unrestricted
 */
export default class DiskMenu {

    static localFiles = new Map();      // local disk images (Files) by path (see addLocalFile())
    /**
     * DiskMenu(component, control, server, limits, sortBy, aliases)
     *
     * @this {DiskMenu}
     * @param {Component} component (for messages)
     * @param {HTMLSelectElement|null|undefined} control
     * @param {string} [server] (default server of diskettes in library lists)
     * @param {Array} [limits] (drive limits from FDC.getDriveLimits())
     * @param {string|null} [sortBy] ("name", "path", or null to keep list order)
     * @param {Object} [aliases] (path prefixes to replace; eg, {"ia:": "https://proxy/?url=https://archive.org/download/"})
     */
    constructor(component, control, server = "", limits = [], sortBy = "name", aliases = {})
    {
        this.component = component;
        this.control = control || null;
        this.server = server;
        this.limits = limits;
        this.sortBy = sortBy;
        this.aliases = aliases;
        this.hostName = WebLib.getHostName();
        this.nodes = [];
        this.root = this.newNode("", "", null);
        this.root.state = DiskMenu.LOADED;
        this.open = this.root;
        this.aDisks = [];               // every disk in every loaded list
        this.filesURL = "";             // the file index that the lists name, if any (see getFiles())
        this.top = [];                  // [name, value] options listed first (see addFixed())
        this.pending = "";              // the path that show() is still searching for
        this.panel = null;              // the panel element, while it's open (see openPanel())
        this.rows = [];                 // the panel's rows (see renderPanel())
        this.iCursor = -1;              // the index of the panel row with the cursor
        this.typed = "";                // the characters typed to find a row (see onKey())
        this.msTyped = 0;               // and when the last one was typed
        this.onResize = null;           // the window "resize" listener, while the panel is open
        this.onTouch = null;            // the document "touchstart" listener, while the panel is open
        if (this.control) {
            let children = this.control.children;
            for (let i = 0; i < children.length; i++) {
                let child = /** @type {HTMLElement} */ (children[i]);
                if (child.tagName == "OPTGROUP") {
                    let menu = this.newNode(child.getAttribute("label") || "", "", this.root);
                    menu.state = DiskMenu.LOADED;
                    let options = child.children;
                    for (let j = 0; j < options.length; j++) {
                        let option = /** @type {HTMLOptionElement} */ (options[j]);
                        this.addDisk(menu, {'name': option.text, 'path': option.value});
                    }
                    this.sortDisks(menu);
                    this.root.menus.push(menu);
                } else {
                    let option = /** @type {HTMLOptionElement} */ (child);
                    if (!this.addFixed(option.text, option.value)) {
                        this.addDisk(this.root, {'name': option.text, 'path': option.value});
                    }
                }
            }
            if (this.control.addEventListener) this.initPanel();
        }
    }

    /**
     * newNode(title, url, parent)
     *
     * @this {DiskMenu}
     * @param {string} title
     * @param {string} url
     * @param {MenuNode|null} parent
     * @returns {MenuNode}
     */
    newNode(title, url, parent)
    {
        let node = {
            id: this.nodes.length, title, url, select: "", prefix: "", parent,
            menus: [], disks: [], state: DiskMenu.UNLOADED, waiters: []
        };
        this.nodes.push(node);
        return node;
    }

    /**
     * addFixed(name, value)
     *
     * Adds an option that's always listed first, if value is one: "None" (value "") comes first, then "Local Disk"
     * ("?"), and then "Remote Disk" (eg, "??"), whatever order they're added in.
     *
     * @this {DiskMenu}
     * @param {string} name
     * @param {string} value
     * @returns {boolean} true if value is a fixed option's value
     */
    addFixed(name, value)
    {
        if (!DiskMenu.isFixed(value)) return false;
        for (let i = 0; i < this.top.length; i++) if (this.top[i][1] == value) return true;
        let rank = (v) => !v? 0 : (v == "?"? 1 : 2);
        let j = this.top.length;
        while (j > 0 && rank(this.top[j - 1][1]) > rank(value)) j--;
        this.top.splice(j, 0, [name, value]);
        return true;
    }

    /**
     * isFixed(value)
     *
     * @param {string} value
     * @returns {boolean} true if value is the value of an option that's always listed (eg, "None")
     */
    static isFixed(value)
    {
        return !value || value[0] == '?';
    }

    /**
     * addLocalFile(file)
     *
     * Records a local disk image (a File from the "Mount" button), so that the disk can be listed by name and loaded
     * again from the list, and returns its path ("local:" plus its name, size, and time, so that a different file
     * with the same name gets a different path).
     *
     * @param {File} file
     * @returns {string}
     */
    static addLocalFile(file)
    {
        let path = "local:" + file.name + ":" + file.size + ":" + file.lastModified;
        DiskMenu.localFiles.set(path, file);
        return path;
    }

    /**
     * addDisk(node, disk)
     *
     * @this {DiskMenu}
     * @param {MenuNode} node
     * @param {Object} disk
     */
    addDisk(node, disk)
    {
        let path = disk['path'];
        for (let prefix in this.aliases) {
            if (path.indexOf(prefix) == 0) {
                disk['path'] = path = this.aliases[prefix] + path.slice(prefix.length);
                break;
            }
        }
        for (let i = 0; i < node.disks.length; i++) {
            if (node.disks[i]['path'] == path) return;
        }
        node.disks.push(disk);
        this.aDisks.push(disk);
    }

    /**
     * add(name, path)
     *
     * Adds a disk (eg, one that was mounted by path) after the top-level menus, unless it's already listed, or
     * an option that's always listed (see addFixed()).
     *
     * @this {DiskMenu}
     * @param {string} name
     * @param {string} path
     */
    add(name, path)
    {
        if (!this.addFixed(name, path)) {
            if (this.find(DiskMenu.byPath(path))) return;
            this.addDisk(this.root, {'name': name, 'path': path});
            this.sortDisks(this.root);
        }
        this.render();
    }

    /**
     * sortDisks(node)
     *
     * @this {DiskMenu}
     * @param {MenuNode} node
     */
    sortDisks(node)
    {
        let sortBy = this.sortBy;
        if (sortBy) {
            node.disks.sort(function(a, b) {
                return sortBy != "path"? a['name'].localeCompare(b['name']) : a['path'].localeCompare(b['path']);
            });
        }
    }

    /**
     * isAllowed(url)
     *
     * @this {DiskMenu}
     * @param {string} url
     * @returns {boolean} false if url is private and we're not on a local server
     */
    isAllowed(url)
    {
        return this.hostName == "localhost" || url.indexOf("private") < 0;
    }

    /**
     * load(lists, done)
     *
     * Loads the top-level lists (a comma-separated list of URLs, or an array of disks), and then calls done.
     *
     * @this {DiskMenu}
     * @param {Array|string|undefined} lists
     * @param {function()} done
     */
    load(lists, done)
    {
        let menu = this;
        let urls = [];
        if (Array.isArray(lists)) {
            for (let i = 0; i < lists.length; i++) this.addDisk(this.root, lists[i]);
            this.sortDisks(this.root);
        } else if (lists) {
            urls = lists.split(',').map((url) => url.trim()).filter((url) => url && menu.isAllowed(url));
        }
        let results = [], cLoaded = 0;
        let loaded = function() {
            for (let i = 0; i < urls.length; i++) {
                if (results[i]) menu.parse(menu.root, results[i], urls[i]);
            }
            menu.render();
            done();
        };
        if (!urls.length) {
            loaded();
            return;
        }
        for (let i = 0; i < urls.length; i++) {
            DiskMenu.fetch(this.component, urls[i], function(data) {
                results[i] = data;
                if (++cLoaded == urls.length) loaded();
            });
        }
    }

    /**
     * parse(node, data, url)
     *
     * @this {DiskMenu}
     * @param {MenuNode} node
     * @param {Object} data
     * @param {string} url (of the list, for resolving relative URLs)
     */
    parse(node, data, url)
    {
        let files = data['@files'];
        if (files && !this.filesURL) {
            this.filesURL = /^(\/|[a-z]+:)/i.test(files)? files : url.replace(/[^/]*$/, "") + files;
        }
        let menus = data['@menus'];
        if (menus) {
            for (let title in menus) {
                let entry = menus[title];
                let sURL = typeof entry == "string"? entry : entry['@menu'];
                if (!sURL || !this.isAllowed(sURL)) continue;
                let i;
                for (i = 0; i < node.menus.length; i++) {
                    if (node.menus[i].title == title) break;
                }
                if (i < node.menus.length) continue;
                if (!/^(\/|[a-z]+:)/i.test(sURL)) sURL = url.replace(/[^/]*$/, "") + sURL;
                let menu = this.newNode(title, sURL, node);
                if (typeof entry == "object") {
                    menu.select = entry['@select'] || "";
                    menu.prefix = entry['@prefix'] || "";
                    for (let prefix in this.aliases) {
                        if (menu.prefix.indexOf(prefix) == 0) {
                            menu.prefix = this.aliases[prefix] + menu.prefix.slice(prefix.length);
                        }
                    }
                }
                node.menus.push(menu);
            }
        }
        let disks = [];
        JSONLib.parseDiskettes(disks, JSONLib.selectLibrary(data, node.select), "/pcx86", this.server, this.hostName, this.limits);
        for (let i = 0; i < disks.length; i++) this.addDisk(node, disks[i]);
        this.sortDisks(node);
    }

    /**
     * expand(node, done)
     *
     * Loads the node's list, if it hasn't been loaded yet, and then calls done.
     *
     * @this {DiskMenu}
     * @param {MenuNode} node
     * @param {function()} done
     */
    expand(node, done)
    {
        if (node.state == DiskMenu.LOADED) {
            done();
            return;
        }
        node.waiters.push(done);
        if (node.state == DiskMenu.LOADING) return;
        node.state = DiskMenu.LOADING;
        let menu = this;
        DiskMenu.fetch(this.component, node.url, function(data) {
            if (data) menu.parse(node, data, node.url);
            node.state = DiskMenu.LOADED;
            let waiters = node.waiters;
            node.waiters = [];
            for (let i = 0; i < waiters.length; i++) waiters[i]();
        });
    }

    /**
     * byName(name)
     *
     * @param {string} name
     * @returns {function(Object):boolean}
     */
    static byName(name)
    {
        return function(disk) { return disk['name'] == name; };
    }

    /**
     * byPath(path)
     *
     * @param {string} path
     * @returns {function(Object):boolean}
     */
    static byPath(path)
    {
        return function(disk) { return disk['path'] == path; };
    }

    /**
     * expandPath(path)
     *
     * @this {DiskMenu}
     * @param {string} path
     * @returns {string} (the path with any alias prefix, like "ia:", replaced)
     */
    expandPath(path)
    {
        for (let prefix in this.aliases) {
            if (!path.indexOf(prefix)) return this.aliases[prefix] + path.slice(prefix.length);
        }
        return path;
    }

    /**
     * searchDisks(sSpec, done)
     *
     * Finds the disks that match sSpec, for a request from a program in the machine (see FDC.intDOS()), and calls
     * done with an array of matches, each with 'name' and 'path' properties (and, for a file match, 'file' and 'date'
     * properties), sorted by name (or by file):
     *
     *      "None" matches no disk (an empty path, to remove the disk);
     *      a spec containing "/" is a path or URL (whose alias prefix, like "ia:", is replaced);
     *      a disk's name (in any case) matches that disk, loading lists only until it's found;
     *      otherwise, the spec's words (a quoted phrase is one word) must all appear in a disk's name, in any order,
     *      except for file names (words with a wildcard, or "name.ext" with a letter in it), which match the disks
     *      that have a file of that name in the file index (see getFiles()), if the other words match their names.
     *
     * If no file matches, the file names are treated as ordinary words.
     *
     * @this {DiskMenu}
     * @param {string} sSpec
     * @param {function(Array.<Object>)} done
     */
    searchDisks(sSpec, done)
    {
        let menu = this;
        let sName = sSpec.trim().replace(/^"(.*)"$/, "$1");
        if (sName.toUpperCase() == "NONE") {
            done([{'name': "None", 'path': ""}]);
            return;
        }
        if (sName.indexOf('/') >= 0) {
            done([{'name': sName.replace(/^.*\//, ""), 'path': this.expandPath(sName)}]);
            return;
        }
        let words = [];
        sSpec.replace(/"([^"]*)"?|(\S+)/g, function(s, quoted, word) {
            word = (quoted !== undefined? quoted : word).trim().toUpperCase();
            if (word) words.push(word);
            return s;
        });
        let sUpper = sName.toUpperCase();
        let byName = function(a, b) { return a['name'].localeCompare(b['name']); };
        let matchWords = function(disk, words) {
            let name = disk['name'].toUpperCase();
            for (let i = 0; i < words.length; i++) {
                if (name.indexOf(words[i]) < 0) return false;
            }
            return true;
        };
        let searchNames = function() {
            let items = [], paths = {};
            for (let i = 0; i < menu.aDisks.length; i++) {
                let disk = menu.aDisks[i];
                if (paths[disk['path']] || !matchWords(disk, words)) continue;
                paths[disk['path']] = true;
                items.push({'name': disk['name'], 'path': disk['path']});
            }
            done(items.sort(byName));
        };
        this.search(function(disk) { return disk['name'].toUpperCase() == sUpper; }, "", function(result) {
            if (result) {
                done([{'name': result.disk['name'], 'path': result.disk['path']}]);
                return;
            }
            menu.loadAll(function() {
                let files = words.filter(DiskMenu.isFileName);
                if (!files.length) {
                    searchNames();
                    return;
                }
                let others = words.filter((word) => !DiskMenu.isFileName(word));
                menu.getFiles(files, function(entries) {
                    let items = [], disks = {};
                    for (let i = 0; i < menu.aDisks.length; i++) disks[menu.aDisks[i]['path']] = menu.aDisks[i];
                    for (let i = 0; i < entries.length; i++) {
                        let entry = entries[i];
                        let disk = disks[menu.expandPath(entry.path)];
                        if (!disk || !matchWords(disk, others)) continue;
                        items.push({
                            'name': disk['name'], 'path': disk['path'],
                            'file': "\\" + (entry.dir? entry.dir.replace(/\//g, "\\") + "\\" : "") + entry.file,
                            'date': entry.date
                        });
                    }
                    if (!items.length) {
                        searchNames();
                        return;
                    }
                    done(items.sort(function(a, b) {
                        return a['file'].localeCompare(b['file']) || a['date'].localeCompare(b['date']) || byName(a, b);
                    }));
                });
            });
        });
    }

    /**
     * isFileName(word)
     *
     * @param {string} word
     * @returns {boolean} true if word has a wildcard, or is a DOS file name ("name.ext") with a letter in it
     */
    static isFileName(word)
    {
        return /[*?]/.test(word) || /^[^.]{1,8}\.[^.]{1,3}$/.test(word) && /[A-Z]/i.test(word);
    }

    /**
     * getFiles(names, done)
     *
     * Looks up file names (in upper case, with DOS wildcards) in the file index that the lists name (see parse()),
     * and calls done with an array of the files found, each an object with file, path (the disk's path), dir, and
     * date ("YYYY-MM-DD", or "") properties.  A name without a period matches any extension, as it would in DIR.
     *
     * The index is a JSON object (see tools/misc/diskindex.js) with "disks", an array of disk paths, "dirs", an array
     * of directories (with "/" separators and no leading "/", or "" for the root), and "files", an object whose
     * properties are file names, each an array of three numbers for each file of that name: an index into "disks",
     * an index into "dirs", and the file's date (YYYYMMDD, or 0 if unknown).  A large index instead has "@shards",
     * the folder (relative to the index) of the files that hold its "dirs" and "files", one for each first character
     * of a file name (eg, "A.json", or "_.json" for a name that doesn't start with a letter or digit), so a name
     * must start with a letter or digit, not a wildcard, to be looked up in one.
     *
     * @this {DiskMenu}
     * @param {Array.<string>} names
     * @param {function(Array.<Object>)} done
     */
    getFiles(names, done)
    {
        let menu = this, found = [];
        if (!this.filesURL) {
            done(found);
            return;
        }
        let patterns = names.map(function(name) {
            if (name.indexOf('.') < 0) name += ".*";
            return new RegExp("^" + name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^.]*").replace(/\?/g, "[^.]?") + "$", "i");
        });
        let scan = function(index, table) {
            let disks = index && index['disks'], dirs = table && table['dirs'], files = table && table['files'];
            if (!disks || !dirs || !files) return;
            for (let file in files) {
                if (!patterns.some((re) => re.test(file))) continue;
                let a = files[file];
                for (let i = 0; i + 2 < a.length; i += 3) {
                    let date = a[i + 2]? String(a[i + 2]).replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3") : "";
                    found.push({file: file, path: disks[a[i]], dir: dirs[a[i + 1]], date: date});
                }
            }
        };
        DiskMenu.fetch(this.component, this.filesURL, function(index) {
            let shards = index && index['@shards'];
            if (!shards) {
                scan(index, index);
                done(found);
                return;
            }
            let base = /^(\/|[a-z]+:)/i.test(shards)? shards : menu.filesURL.replace(/[^/]*$/, "") + shards;
            let keys = [];
            for (let i = 0; i < names.length; i++) {
                let ch = names[i][0];
                if (ch == '*' || ch == '?') continue;
                let key = /[A-Z0-9]/i.test(ch)? ch.toUpperCase() : "_";
                if (keys.indexOf(key) < 0) keys.push(key);
            }
            let cLoaded = 0;
            if (!keys.length) {
                done(found);
                return;
            }
            for (let i = 0; i < keys.length; i++) {
                DiskMenu.fetch(menu.component, base + keys[i] + ".json", function(shard) {
                    scan(index, shard);
                    if (++cLoaded == keys.length) done(found);
                });
            }
        });
    }

    /**
     * find(test, node)
     *
     * Finds a disk in the lists loaded so far (each list's disks before those of its menus).
     *
     * @this {DiskMenu}
     * @param {function(Object):boolean} test
     * @param {MenuNode} [node]
     * @returns {Object|null} ({node, disk}) if found
     */
    find(test, node = this.root)
    {
        for (let i = 0; i < node.disks.length; i++) {
            if (test(node.disks[i])) return {node, disk: node.disks[i]};
        }
        for (let i = 0; i < node.menus.length; i++) {
            if (node.menus[i].state == DiskMenu.LOADED) {
                let result = this.find(test, node.menus[i]);
                if (result) return result;
            }
        }
        return null;
    }

    /**
     * search(test, path, done, node)
     *
     * Like find(), but loads lists as needed (skipping any whose "@prefix" path doesn't match), and calls done
     * with the result.  The lists already loaded (eg, an <optgroup>'s) are checked first, so that finding a disk in
     * one of them loads no other lists.
     *
     * Otherwise, every list that might be searched starts loading now (see prefetch()), and the lists are then
     * searched in order (see searchMenus()), so a search waits for only as many round trips as the menus are deep,
     * rather than one for every menu it opens in turn, and it still finds the same disk.
     *
     * @this {DiskMenu}
     * @param {function(Object):boolean} test
     * @param {string} path (the path being searched for, if any)
     * @param {function((Object|null))} done
     * @param {MenuNode} [node]
     */
    search(test, path, done, node = this.root)
    {
        let result = this.find(test, node);
        if (result) {
            done(result);
            return;
        }
        this.prefetch(node, path);
        this.searchMenus(test, path, done, node);
    }

    /**
     * prefetch(node, path)
     *
     * Starts loading the lists of the node's menus, and as each one loads, the lists of its menus, and so on, except
     * for any menu with a "@prefix" (like the ranges of a large list), which is loaded only if path starts with it
     * (or else in turn, by searchMenus(), when a search without a path reaches it).
     *
     * @this {DiskMenu}
     * @param {MenuNode} node
     * @param {string} path
     */
    prefetch(node, path)
    {
        let menu = this;
        for (let i = 0; i < node.menus.length; i++) {
            let child = node.menus[i];
            if (child.prefix && (!path || path.indexOf(child.prefix))) continue;
            this.expand(child, function() { menu.prefetch(child, path); });
        }
    }

    /**
     * searchMenus(test, path, done, node)
     *
     * Searches the node's disks, and then its menus in order (loading each one's list, if it hasn't been loaded
     * yet), and calls done with the first disk found, or null.  Unlike find(), it checks every list in order, not
     * just those loaded so far, so the disk it finds doesn't depend on which lists that prefetch() started loading
     * happened to load first.
     *
     * @this {DiskMenu}
     * @param {function(Object):boolean} test
     * @param {string} path (the path being searched for, if any)
     * @param {function((Object|null))} done
     * @param {MenuNode} node
     */
    searchMenus(test, path, done, node)
    {
        for (let i = 0; i < node.disks.length; i++) {
            if (test(node.disks[i])) {
                done({node, disk: node.disks[i]});
                return;
            }
        }
        let menu = this, i = 0;
        let next = function() {
            while (i < node.menus.length) {
                let child = node.menus[i++];
                if (path && child.prefix && path.indexOf(child.prefix) != 0) continue;
                menu.expand(child, function() {
                    menu.searchMenus(test, path, function(result) {
                        if (result) done(result); else next();
                    }, child);
                });
                return;
            }
            done(null);
        };
        next();
    }

    /**
     * loadAll(done)
     *
     * Loads every list (eg, for a machine without a disk list control, so that aDisks lists every disk).
     *
     * @this {DiskMenu}
     * @param {function()} done
     */
    loadAll(done)
    {
        this.search(function(disk) { return false; }, "", function(result) { done(); });
    }

    /**
     * getName(path)
     *
     * @this {DiskMenu}
     * @param {string} path
     * @returns {string|null}
     */
    getName(path)
    {
        let result = this.find(DiskMenu.byPath(path));
        return result? result.disk['name'] : null;
    }

    /**
     * isOpen(node)
     *
     * @this {DiskMenu}
     * @param {MenuNode} node
     * @returns {boolean}
     */
    isOpen(node)
    {
        for (let open = this.open; open; open = open.parent) {
            if (open == node) return true;
        }
        return false;
    }

    /**
     * show(path)
     *
     * Selects the disk with the given path, and opens the menus that contain it (loading lists until it's found, if
     * necessary); a path that isn't a disk (eg, "" for "None") closes all the menus.
     *
     * @this {DiskMenu}
     * @param {string} path
     */
    show(path)
    {
        let result = path && this.find(DiskMenu.byPath(path));
        this.pending = "";
        if (result || DiskMenu.isFixed(path)) {
            this.open = result? result.node : this.root;
            this.render(path);
            return;
        }
        this.render(path);
        this.pending = path;
        let menu = this;
        this.search(DiskMenu.byPath(path), path, function(result) {
            if (result && menu.pending == path) {
                menu.pending = "";
                menu.open = result.node;
                menu.render(path);
            }
        });
    }

    /**
     * render(value)
     *
     * Rebuilds the control's options, which are only the options that are always listed (see addFixed()) and the
     * selected disk (since the panel lists the menus and disks), and selects the option with the given value (or
     * else the first option).
     *
     * @this {DiskMenu}
     * @param {string} [value] (default is the current value)
     */
    render(value)
    {
        let control = this.control;
        if (!control) return;
        if (value === undefined) value = control.value;
        let fragment = document.createDocumentFragment();
        let addOption = function(text, value) {
            let option = document.createElement("option");
            option.text = text;
            option.value = value;
            fragment.appendChild(option);
        };
        for (let i = 0; i < this.top.length; i++) addOption(this.top[i][0], this.top[i][1]);
        let name = DiskMenu.isFixed(value)? null : this.getName(value);
        if (name != null) addOption(name, value);
        control.textContent = "";
        control.appendChild(fragment);
        control.value = value;
        if (control.selectedIndex < 0) control.selectedIndex = 0;
        if (this.panel) this.renderPanel();
    }

    /**
     * initPanel()
     *
     * Replaces the control's own drop-down list with a panel (see openPanel()) that lists the menus and disks, so
     * that opening or closing a menu doesn't close the list.  The control still shows (and holds) the selected disk,
     * and selecting a disk (or a fixed option, like "None") in the panel fires the control's "change" event.
     *
     * @this {DiskMenu}
     */
    initPanel()
    {
        let menu = this, control = this.control;
        let onPress = function(event) {
            event.preventDefault();
            if (menu.panel) menu.closePanel(); else menu.openPanel();
            /*
             * On touch devices, focusing a select opens the native picker (eg, iOS Safari), which covers the panel,
             * and dismissing it blurs the control, which closes the panel; openPanel() closes it on outside touches.
             */
            if (event.type != "touchend") control.focus();
        };
        control.addEventListener("mousedown", onPress);
        control.addEventListener("touchstart", function(event) {
            event.preventDefault();             // keep the native picker closed
        });
        control.addEventListener("touchend", onPress);
        control.addEventListener("keydown", function(event) {
            if (menu.onKey(/** @type {KeyboardEvent} */ (event))) event.preventDefault();
        });
        control.addEventListener("blur", function(event) {
            menu.closePanel();
        });
    }

    /**
     * openPanel()
     *
     * @this {DiskMenu}
     */
    openPanel()
    {
        let menu = this, control = this.control, win = globals.window;
        let style = win.getComputedStyle(control);
        let rect = control.getBoundingClientRect();
        let panel = this.panel = document.createElement("div");
        let background = style.backgroundColor;
        if (!background || background == "transparent" || background == "rgba(0, 0, 0, 0)") background = "Canvas";
        panel.style.cssText = "position:absolute;z-index:1000;box-sizing:border-box;overflow:auto;padding:2px 0;" +
            "border:1px solid GrayText;box-shadow:0 2px 6px rgba(0,0,0,0.3);cursor:default;user-select:none";
        panel.style.font = style.font;
        panel.style.color = style.color;
        panel.style.backgroundColor = background;
        panel.style.left = (rect.left + win.scrollX) + "px";
        panel.style.minWidth = rect.width + "px";
        panel.style.maxWidth = Math.max(rect.width, win.innerWidth - rect.left - 8) + "px";
        let below = win.innerHeight - rect.bottom - 8, above = rect.top - 8;
        let fBelow = (below >= 240 || below >= above);
        panel.style.maxHeight = Math.min(Math.max(fBelow? below : above, 120), 480) + "px";
        panel.setAttribute("role", "listbox");
        panel.addEventListener("mousedown", function(event) {
            event.preventDefault();             // keep the focus on the control
        });
        panel.addEventListener("click", function(event) {
            let i = DiskMenu.getRow(event.target);
            if (i >= 0) menu.activate(i);
        });
        panel.addEventListener("mousemove", function(event) {
            let i = DiskMenu.getRow(event.target);
            if (i >= 0 && i != menu.iCursor && !menu.rows[i].fInfo) menu.setCursor(i, false);
        });
        document.body.appendChild(panel);
        this.renderPanel(control.value);
        panel.style.top = (fBelow? rect.bottom + win.scrollY : rect.top + win.scrollY - panel.offsetHeight) + "px";
        this.onResize = function() { menu.closePanel(); };
        win.addEventListener("resize", this.onResize);
        this.onTouch = function(event) {
            let target = /** @type {Node} */ (event.target);
            if (!panel.contains(target) && !control.contains(target)) menu.closePanel();
        };
        document.addEventListener("touchstart", this.onTouch, true);
    }

    /**
     * closePanel()
     *
     * @this {DiskMenu}
     */
    closePanel()
    {
        if (this.panel) {
            this.panel.parentNode.removeChild(this.panel);
            this.panel = null;
            globals.window.removeEventListener("resize", this.onResize);
            document.removeEventListener("touchstart", this.onTouch, true);
        }
    }

    /**
     * getRow(element)
     *
     * @param {EventTarget} element
     * @returns {number} index of the panel row containing element (or -1)
     */
    static getRow(element)
    {
        for (let e = /** @type {Element} */ (element); e && e.getAttribute; e = e.parentElement) {
            let row = e.getAttribute("data-row");
            if (row != null) return +row;
        }
        return -1;
    }

    /**
     * renderPanel(key)
     *
     * Rebuilds the panel's rows (one for each fixed option, open menu, and disk in an open menu), and puts the cursor
     * on the row for key (a menu or a value; default is the row the cursor is on, if any, else the selected disk).
     *
     * @this {DiskMenu}
     * @param {MenuNode|string} [key]
     */
    renderPanel(key)
    {
        let menu = this, panel = this.panel;
        if (!panel) return;
        if (key === undefined) {
            let row = this.rows[this.iCursor];
            key = row? (row.node || row.value) : this.control.value;
        }
        let rows = this.rows = [];
        let addRow = function(text, value, level, parent, node, fInfo) {
            rows.push({text, value, level, parent, node, fInfo});
        };
        let addNode = function(node, level) {
            for (let i = 0; i < node.menus.length; i++) {
                let child = node.menus[i];
                addRow(child.title, "", level, node, child, false);
                if (menu.isOpen(child)) {
                    if (child.state != DiskMenu.LOADED) {
                        addRow("Loading...", "", level + 1, child, null, true);
                    } else {
                        addNode(child, level + 1);
                        if (!child.menus.length && !child.disks.length) addRow("(none)", "", level + 1, child, null, true);
                    }
                }
            }
            for (let i = 0; i < node.disks.length; i++) {
                addRow(node.disks[i]['name'], node.disks[i]['path'], level, node, null, false);
            }
        };
        for (let i = 0; i < this.top.length; i++) addRow(this.top[i][0], this.top[i][1], 0, this.root, null, false);
        addNode(this.root, 0);
        let value = this.control.value, iCursor = -1;
        let fragment = document.createDocumentFragment();
        for (let i = 0; i < rows.length; i++) {
            let row = rows[i];
            let element = document.createElement("div");
            element.setAttribute("data-row", i.toString());
            element.setAttribute("role", "option");
            element.textContent = (row.node? (this.isOpen(row.node)? "▾ " : "▸ ") : "") + row.text;
            element.style.cssText = "padding:1px 8px 1px " + (8 + row.level * 16) + "px;white-space:nowrap;" +
                "overflow:hidden;text-overflow:ellipsis";
            if (row.node) {
                element.setAttribute("aria-expanded", this.isOpen(row.node)? "true" : "false");
            } else if (row.fInfo) {
                element.style.fontStyle = "italic";
                element.style.opacity = "0.6";
            } else if (row.value == value) {
                element.style.fontWeight = "bold";
                element.setAttribute("aria-selected", "true");
            }
            if (iCursor < 0 && !row.fInfo && (row.node? row.node == key : row.value == key)) iCursor = i;
            fragment.appendChild(element);
        }
        let scrollTop = panel.scrollTop;
        panel.textContent = "";
        panel.appendChild(fragment);
        panel.scrollTop = scrollTop;
        this.iCursor = -1;
        this.setCursor(iCursor >= 0? iCursor : 0, true);
    }

    /**
     * setCursor(i, fScroll)
     *
     * @this {DiskMenu}
     * @param {number} i (row index)
     * @param {boolean} fScroll (true to scroll the row into view)
     */
    setCursor(i, fScroll)
    {
        let panel = this.panel;
        let elements = panel.children;
        let element = elements[this.iCursor];
        if (element) element.style.backgroundColor = element.style.color = "";
        this.iCursor = i;
        element = elements[i];
        if (element) {
            element.style.backgroundColor = "Highlight";
            element.style.color = "HighlightText";
            if (fScroll) {
                if (element.offsetTop < panel.scrollTop) {
                    panel.scrollTop = element.offsetTop;
                } else if (element.offsetTop + element.offsetHeight > panel.scrollTop + panel.clientHeight) {
                    panel.scrollTop = element.offsetTop + element.offsetHeight - panel.clientHeight;
                }
            }
        }
    }

    /**
     * moveCursor(delta)
     *
     * Moves the cursor by delta rows (skipping rows like "Loading..."), stopping at the first or last row.
     *
     * @this {DiskMenu}
     * @param {number} delta
     */
    moveCursor(delta)
    {
        let i = this.iCursor, iLast = i, step = delta < 0? -1 : 1;
        for (let n = Math.abs(delta); n > 0; ) {
            i += step;
            if (i < 0 || i >= this.rows.length) break;
            if (!this.rows[i].fInfo) {
                iLast = i;
                n--;
            }
        }
        this.setCursor(iLast, true);
    }

    /**
     * activate(i)
     *
     * Opens or closes the menu in row i, or selects the disk (or fixed option) in row i and closes the panel.
     *
     * @this {DiskMenu}
     * @param {number} i
     */
    activate(i)
    {
        let row = this.rows[i];
        if (!row || row.fInfo) return;
        if (row.node) {
            this.toggle(row.node);
            return;
        }
        this.closePanel();
        if (this.control.value != row.value) {
            this.render(row.value);
            this.control.dispatchEvent(new Event("change"));
        }
    }

    /**
     * toggle(node)
     *
     * Opens the menu (loading its list, if necessary) and closes any other, or closes it, if it's open.
     *
     * @this {DiskMenu}
     * @param {MenuNode} node
     */
    toggle(node)
    {
        let menu = this;
        if (this.isOpen(node)) {
            this.open = node.parent || this.root;
        } else {
            this.open = node;
            this.expand(node, function() {
                if (menu.open == node) menu.renderPanel();
            });
        }
        this.renderPanel(node);
    }

    /**
     * onKey(event)
     *
     * Handles the control's keys: while the panel is closed, the keys that would change the selection or open the
     * control's list open the panel instead; while it's open, Up, Down, Page Up, Page Down, Home, and End move the
     * cursor, Right opens a menu, Left closes one (or moves to the menu containing the row), Enter or Space opens or
     * closes a menu or selects a disk, Escape closes the panel, and other characters move the cursor to the next row
     * that starts with the characters typed (within the last second).
     *
     * @this {DiskMenu}
     * @param {KeyboardEvent} event
     * @returns {boolean} true if the key was handled
     */
    onKey(event)
    {
        let key = event.key;
        if (event.ctrlKey || event.metaKey) return false;
        if (!this.panel) {
            if (key == "Tab" || key == "Escape" || key.length > 1 && key.indexOf("Arrow") && key != "Enter" && key != "F4") {
                return false;
            }
            this.openPanel();
            if (key.length > 1 || key == " ") return true;
        }
        let row = this.rows[this.iCursor];
        switch (key) {
        case "ArrowDown":
            this.moveCursor(1);
            break;
        case "ArrowUp":
            this.moveCursor(-1);
            break;
        case "PageDown":
            this.moveCursor(10);
            break;
        case "PageUp":
            this.moveCursor(-10);
            break;
        case "Home":
            this.setCursor(0, true);
            break;
        case "End":
            this.moveCursor(this.rows.length);
            break;
        case "ArrowRight":
            if (row && row.node && !this.isOpen(row.node)) this.toggle(row.node);
            break;
        case "ArrowLeft":
            if (row && row.node && this.isOpen(row.node)) {
                this.toggle(row.node);
            } else if (row && row.parent != this.root) {
                for (let i = 0; i < this.rows.length; i++) {
                    if (this.rows[i].node == row.parent) this.setCursor(i, true);
                }
            }
            break;
        case "Enter":
        case " ":
            this.activate(this.iCursor);
            break;
        case "Escape":
        case "Tab":
            this.closePanel();
            return key == "Escape";
        default:
            if (key.length != 1) return false;
            let now = Date.now();
            this.typed = (now - this.msTyped < 1000? this.typed : "") + key.toLowerCase();
            this.msTyped = now;
            for (let n = 0; n < this.rows.length; n++) {
                let i = (this.iCursor + n + (this.typed.length == 1? 1 : 0)) % this.rows.length;
                if (!this.rows[i].fInfo && !this.rows[i].text.toLowerCase().indexOf(this.typed)) {
                    this.setCursor(i, true);
                    break;
                }
            }
            break;
        }
        return true;
    }

    /**
     * fetch(component, url, done)
     *
     * Loads the list at url (each list is loaded only once, however many menus or machines use it), and then calls
     * done with its data (or null, if it couldn't be loaded).
     *
     * @param {Component} component (for messages)
     * @param {string} url
     * @param {function((Object|null))} done
     */
    static fetch(component, url, done)
    {
        let entry = DiskMenu.lists[url];
        if (entry) {
            if (entry.waiters) entry.waiters.push(done); else done(entry.data);
            return;
        }
        entry = DiskMenu.lists[url] = {data: null, waiters: [done]};
        WebLib.getResource(url, "json", true, function(sURL, sResponse, nErrorCode) {
            let privateURL = url.indexOf("private") >= 0;
            if (sResponse && !nErrorCode) {
                try {
                    entry.data = /** @type {Object} */ (JSON.parse(sResponse));
                } catch(err) {
                    if (!privateURL || sResponse[0] != '<') component.printf(MESSAGE.WARNING, "Unable to parse %s: %s\n", url, err.message);
                }
            } else {
                if (!privateURL) component.printf(MESSAGE.WARNING, "Unable to open %s (%d)\n", url, nErrorCode);
            }
            let waiters = entry.waiters;
            entry.waiters = null;
            for (let i = 0; i < waiters.length; i++) waiters[i](entry.data);
        }, component.cmp && !component.cmp.flags.powered? undefined : function(nState) {
            /**
             * Lists fetched before the machine is powered (ie, during startup) don't report their progress,
             * so that they don't clutter the startup messages.
             */
            component.printf(MESSAGE.PROGRESS, "Loading %s...\n", url);
        });
    }
}

DiskMenu.UNLOADED = 0;
DiskMenu.LOADING = 1;
DiskMenu.LOADED = 2;

/**
 * Every list loaded so far, by URL (each an object with 'data' and, while it's loading, 'waiters').
 */
DiskMenu.lists = {};
