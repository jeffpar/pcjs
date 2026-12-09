/**
 * @fileoverview Lets the visitor resize a page's machines by dragging their side edges
 * @copyright © 2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * Every PCx86 or VT100 machine (a "machine" div from _includes/machine.html, machines/pcx86/xsl/components.xsl, or
 * _includes/machines/vt100) gets a grip on each side edge.  A machine stays centered in its column, so dragging either
 * grip moves both edges (narrowing or widening it, up to the column's width), and double-clicking a grip restores its
 * full width.  Widths are percentages of the column, so they follow the window's width, and each one is saved in
 * localStorage (STORAGE_KEY, which maps a page's path and the machine's id, or else the id of its first element that
 * has one, eg, a VT100's chassis, to its width), so the machine keeps it when the page is reloaded.
 * _includes/web/head.html applies the saved widths, with a style sheet ("machine-widths"), before the page is first
 * drawn, and the inline styles set here replace it.
 *
 * Machines defined by XML files are inserted into the page after it's loaded (see embedMachine() in
 * machines/modules/v2/embed.js, which replaces their "machine-placeholder" divs), so new machines are watched for, too.
 */

(function() {
    const MIN_WIDTH = 280;      // the narrowest a machine can be dragged to
    const SNAP_WIDTH = 24;      // within this many pixels of full width, a machine is restored
    const STORAGE_KEY = "machineWidths";
    const SELECTOR = "div.machine.pcx86, div.machine.vt100";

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
         * resize(width)
         *
         * Machines rescale their screens on their own, but anything that follows the window's size (eg, the text
         * overlay on a screen, or an open disk menu) needs a "resize" event, at most once per animation frame.
         *
         * @param {string} width (eg, "62.5%", or "" for full width)
         */
        function resize(width) {
            machine.style.width = width;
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
            if (machine.style.width) widths[key] = machine.style.width; else delete widths[key];
            try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(widths));
            } catch (e) { /* no storage */ }
        }

        if (widths[key]) resize(widths[key]);
        machine.classList.add("machine-resizable");
        ["left", "right"].forEach(function(side) {
            let grip = document.createElement("div");
            grip.className = "machine-grip machine-grip-" + side;
            grip.title = "Drag to resize (double-click to restore)";
            grip.addEventListener("dblclick", function() { resize(""); save(); });
            grip.addEventListener("pointerdown", function(event) {
                if (event.button) return;
                event.preventDefault();
                grip.setPointerCapture(event.pointerId);
                document.body.classList.add("machine-resizing");
                let startX = event.clientX, startWidth = machine.getBoundingClientRect().width;
                let s = getComputedStyle(machine.parentElement);
                let full = machine.parentElement.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
                function move(event) {
                    let dx = (event.clientX - startX) * (side == "right"? 2 : -2);
                    let width = Math.max(MIN_WIDTH, Math.min(full, startWidth + dx));
                    resize(width > full - SNAP_WIDTH? "" : (width * 100 / full).toFixed(2) + "%");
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

    if (document.querySelector("div.machine-placeholder")) {
        new MutationObserver(function(mutations) {
            mutations.forEach(function(mutation) {
                mutation.addedNodes.forEach(function(node) {
                    if (node.nodeType != Node.ELEMENT_NODE) return;
                    if (node.matches(SELECTOR)) addGrips(node);
                    node.querySelectorAll(SELECTOR).forEach(addGrips);
                });
            });
        }).observe(document.body, { childList: true, subtree: true });
    }

    /**
     * Once the machines that exist have their inline widths, the "machine-widths" style sheet is no longer needed;
     * it stays while there are machines still to be inserted, so that they start out at their saved widths, too.
     */
    let style = document.getElementById("machine-widths");
    if (style && !document.querySelector("div.machine-placeholder")) style.remove();
})();
