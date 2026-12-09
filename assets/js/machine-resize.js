/**
 * @fileoverview Lets the visitor resize a page's machines by dragging their side edges
 * @copyright © 2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * Every PCx86 or VT100 machine (a "machine" div from _includes/machine.html, machines/pcx86/xsl/components.xsl, or
 * _includes/machines/vt100) gets a grip on each side edge.  A machine stays centered in its column, so dragging either
 * grip moves both edges (narrowing or widening it), and double-clicking a grip restores its full width.  A machine
 * widened past its column switches the page to its single-column layout (the one for windows 960px wide or less; see
 * _sass/jekyll-theme-minimal.scss) by giving the <html> element a "machine-wide" class, which moves the sidebar to the
 * bottom, so the machine can keep growing, up to the width of the page.  Widths are percentages of the column, so they
 * follow the window's width, and each one is saved in localStorage (STORAGE_KEY, which maps a page's path and the
 * machine's id, or else the id of its first element that has one, eg, a VT100's chassis, to its width, with a WIDE
 * prefix if it's a percentage of the single column), so the machine keeps it when the page is reloaded.
 * _includes/web/head.html applies the saved widths (and the "machine-wide" class), with a style sheet
 * ("machine-widths"), before the page is first drawn; its rules skip machines that have grips, so the inline styles
 * set here replace them.
 *
 * Machines defined by XML files are inserted into the page after it's loaded (see embedMachine() in
 * machines/modules/v2/embed.js, which replaces their "machine-placeholder" divs), so new machines are watched for, too.
 */

(function() {
    const MIN_WIDTH = 280;      // the narrowest a machine can be dragged to
    const SNAP_WIDTH = 24;      // within this many pixels of its column's width, a machine is restored to full width
    const STORAGE_KEY = "machineWidths";
    const SELECTOR = "div.machine.pcx86, div.machine.vt100";
    const WIDE = "wide ";       // the prefix of a saved width that's a percentage of the single-column layout's column
    const WIDE_CLASS = "machine-wide";

    let root = document.documentElement;
    let wideMachines = new Set();
    let widths = {};
    try {
        widths = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
    } catch (e) { /* no storage (or nothing valid in it) */ }

    /**
     * addGrips(machine)
     *
     * @param {HTMLElement} machine
     */
    function addGrips(machine) {
        if (machine.classList.contains("machine-resizable")) return;
        let id = machine.id || (machine.querySelector("[id]") || {}).id;
        let frame = 0, key = id && location.pathname + "#" + id;

        /**
         * columnWidth(wide)
         *
         * @param {boolean} wide (true for the width of the machine's column in the single-column layout)
         * @returns {number}
         */
        function columnWidth(wide) {
            let wasWide = root.classList.contains(WIDE_CLASS);
            root.classList.toggle(WIDE_CLASS, wide);
            let parent = machine.parentElement, s = getComputedStyle(parent);
            let width = parent.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
            root.classList.toggle(WIDE_CLASS, wasWide);
            return width;
        }

        /**
         * resize(width, wide)
         *
         * Machines rescale their screens on their own, but anything that follows the window's size (eg, the text
         * overlay on a screen, or an open disk menu) needs a "resize" event, at most once per animation frame.
         *
         * @param {string} width (eg, "62.5%", or "" for full width)
         * @param {boolean} wide (true if width is a percentage of the single-column layout's column)
         */
        function resize(width, wide) {
            machine.style.width = width;
            if (wide) wideMachines.add(machine); else wideMachines.delete(machine);
            root.classList.toggle(WIDE_CLASS, wideMachines.size > 0);
            if (!frame) frame = requestAnimationFrame(function() {
                frame = 0;
                window.dispatchEvent(new Event("resize"));
            });
        }

        /**
         * save()
         *
         * Saves the machine's width (or forgets it, at full width), so the page can restore it when it's reloaded.
         */
        function save() {
            if (!key) return;
            if (machine.style.width) {
                widths[key] = (wideMachines.has(machine)? WIDE : "") + machine.style.width;
            } else {
                delete widths[key];
            }
            try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(widths));
            } catch (e) { /* no storage */ }
        }

        let width = widths[key];
        if (width) {
            let wide = width.startsWith(WIDE);
            resize(wide? width.slice(WIDE.length) : width, wide);
        }
        machine.classList.add("machine-resizable");
        ["left", "right"].forEach(function(side) {
            let grip = document.createElement("div");
            grip.className = "machine-grip machine-grip-" + side;
            grip.title = "Drag to resize (double-click to restore)";
            grip.addEventListener("dblclick", function() { resize("", false); save(); });
            grip.addEventListener("pointerdown", function(event) {
                if (event.button) return;
                event.preventDefault();
                grip.setPointerCapture(event.pointerId);
                document.body.classList.add("machine-resizing");
                let startX = event.clientX, startWidth = machine.getBoundingClientRect().width;
                let full = columnWidth(false), fullWide = columnWidth(true);
                let percent = function(width, full) { return (width * 100 / full).toFixed(2) + "%"; };
                /*
                 * Within SNAP_WIDTH pixels of its column's width (on either side), a machine is restored to its
                 * full width; past that, the page switches to the single-column layout, until the machine reaches
                 * (or snaps to) the full width of that column.  In a window that already has a single column, the
                 * two widths match, so the machine never needs the "machine-wide" class.
                 */
                function move(event) {
                    let dx = (event.clientX - startX) * (side == "right"? 2 : -2);
                    let width = Math.max(MIN_WIDTH, Math.min(fullWide, startWidth + dx));
                    if (width > full + SNAP_WIDTH) {
                        resize(width > fullWide - SNAP_WIDTH? "100%" : percent(width, fullWide), true);
                    } else {
                        resize(width > full - SNAP_WIDTH? "" : percent(width, full), false);
                    }
                }
                function end() {
                    grip.removeEventListener("pointermove", move);
                    grip.removeEventListener("pointerup", end);
                    grip.removeEventListener("pointercancel", end);
                    document.body.classList.remove("machine-resizing");
                    save();
                }
                grip.addEventListener("pointermove", move);
                grip.addEventListener("pointerup", end);
                grip.addEventListener("pointercancel", end);
            });
            machine.appendChild(grip);
        });
    }

    document.querySelectorAll(SELECTOR).forEach(addGrips);

    /**
     * settle()
     *
     * Once every machine has been inserted and has its inline width, the "machine-widths" style sheet is no longer
     * needed (it stays while there are machines still to be inserted, so that they start out at their saved widths,
     * too), and the "machine-wide" class that it may have set should reflect only the machines that are wide (eg,
     * not a machine whose id has since changed).
     *
     * @returns {boolean} (true if no machines remain to be inserted)
     */
    function settle() {
        if (document.querySelector("div.machine-placeholder")) return false;
        let style = document.getElementById("machine-widths");
        if (style) style.remove();
        root.classList.toggle(WIDE_CLASS, wideMachines.size > 0);
        return true;
    }

    if (!settle()) {
        let observer = new MutationObserver(function(mutations) {
            mutations.forEach(function(mutation) {
                mutation.addedNodes.forEach(function(node) {
                    if (node.nodeType != Node.ELEMENT_NODE) return;
                    if (node.matches(SELECTOR)) addGrips(node);
                    node.querySelectorAll(SELECTOR).forEach(addGrips);
                });
            });
            if (settle()) observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }
})();
