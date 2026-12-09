/**
 * @fileoverview Implements the PCx86 PCI (PCI bus configuration space) component
 * @author Jeff Parsons <Jeff@pcjs.org>
 * @copyright © 2012-2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * This file is part of PCjs, a computer emulation software project at <https://www.pcjs.org>.
 */

import MESSAGE from "./message.js";
import Component from "../../../modules/v2/component.js";
import State from "../../../modules/v2/state.js";
import WebLib from "../../../modules/v2/weblib.js";
import { APPCLASS } from "./defines.js";

/**
 * The PCI component gives a machine a PCI bus 0, with PCI configuration mechanism #1: a 32-bit address
 * register at port 0CF8h (enable bit 31, bus in bits 16-23, device in bits 11-15, function in bits 8-10, and
 * register in bits 2-7), and the addressed register's 32 bits at ports 0CFCh-0CFFh, which can be read or written
 * a byte, a word, or a dword at a time.  Device 0 is a host bridge (an Intel 82441FX), and devices that need a
 * PCI slot (eg, E100) call addDevice().  Only function 0 of bus 0 exists; any other address reads all ones.
 *
 * There's no PCI BIOS (INT 1Ah function B1h), so a device's base address registers (BARs) are assigned by the
 * device itself (eg, E100's port), the way a PCI BIOS would have left them, and its command register enables
 * I/O and memory decoding (but not bus mastering, which its driver must enable).  A BAR reads back its size
 * after all ones are written to it, as usual, and its device is told of every change (see writeConfig()), so
 * it can move its ports.
 *
 * @class PCI
 * @unrestricted (allows the class to define properties, both dot and named, outside of the constructor)
 */
export default class PCI extends Component {

    static PORT_ADDR    = 0xCF8;
    static PORT_DATA    = 0xCFC;
    static ADDR_ENABLE  = 0x80000000|0;

    static CMD = {
        IO:         0x0001,
        MEM:        0x0002,
        MASTER:     0x0004
    };

    /**
     * PCI(parms)
     *
     * @this {PCI}
     * @param {Object} parms
     */
    constructor(parms)
    {
        super("PCI", parms, MESSAGE.SERIAL);
        this.aDevices = [];
        this.dwAddr = 0;
        this.host = this.addDevice({'vendor': 0x8086, 'device': 0x1237, 'revision': 0x02, 'class': 0x060000}, 0);
    }

    /**
     * initBus(cmp, bus, cpu, dbg)
     *
     * @this {PCI}
     * @param {Computer} cmp
     * @param {BusX86} bus
     * @param {CPUX86} cpu
     * @param {DebuggerX86} dbg
     */
    initBus(cmp, bus, cpu, dbg)
    {
        this.bus = bus;
        let aIn = {}, aOut = {};
        aIn[0] = PCI.prototype.inAddr;
        aOut[0] = PCI.prototype.outAddr;
        for (let i = 4; i < 8; i++) {
            aIn[i] = PCI.prototype.inData;
            aOut[i] = PCI.prototype.outData;
        }
        bus.addPortInputTable(this, aIn, PCI.PORT_ADDR);
        bus.addPortOutputTable(this, aOut, PCI.PORT_ADDR);
        bus.addPortInputWidth(PCI.PORT_ADDR, 4);
        bus.addPortOutputWidth(PCI.PORT_ADDR, 4);
        this.setReady();
    }

    /**
     * addDevice(component, info, slot)
     *
     * Adds a device to bus 0, in the given slot (device number), or in the first free one after the host bridge's,
     * and returns its configuration record, whose 'config' array (256 bytes) the device can save and restore, and
     * whose 'initial' array is the configuration that a reset restores.  The info object has the device's
     * 'vendor', 'device', 'revision', 'class' (24 bits), 'irq' (the interrupt line that it's wired to, through
     * INTA#), 'bars' (an array of up to 6 objects, each with a 'size' in bytes, a power of two, 'io' (true for an
     * I/O BAR), and its 'base'), and 'changed', a function that's called with the register after every write
     * (the record's properties are quoted, since Closure Compiler could otherwise rename them differently in
     * each module).
     *
     * @this {PCI}
     * @param {Object} info
     * @param {number} [slot]
     * @returns {Object|null}
     */
    addDevice(info, slot)
    {
        if (slot === undefined) {
            for (slot = 1; slot < 32 && this.aDevices[slot]; slot++) {}
        }
        if (slot >= 32 || this.aDevices[slot]) return null;
        let config = new Array(256).fill(0);
        let masks = [0, 0, 0, 0, 0, 0], io = [false, false, false, false, false, false];
        PCI.setWord(config, 0x00, info['vendor']);
        PCI.setWord(config, 0x02, info['device']);
        let classCode = info['class'] || 0;
        config[0x08] = info['revision'] || 0;
        config[0x09] = classCode & 0xff;
        config[0x0A] = (classCode >> 8) & 0xff;
        config[0x0B] = (classCode >> 16) & 0xff;
        PCI.setWord(config, 0x06, 0x0280);              // medium DEVSEL# timing, fast back-to-back capable
        let bars = info['bars'] || [];
        for (let i = 0; i < bars.length && i < 6; i++) {
            let bar = bars[i];
            masks[i] = ~(bar['size'] - 1);
            io[i] = !!bar['io'];
            PCI.setLong(config, 0x10 + i * 4, ((bar['base'] || 0) & masks[i]) | (io[i]? 1 : 0));
        }
        if (info['irq'] !== undefined) {
            config[0x3C] = info['irq'];
            config[0x3D] = 1;                           // INTA#
        }
        PCI.setWord(config, 0x04, PCI.CMD.IO | PCI.CMD.MEM);
        let dev = {'config': config, 'initial': config.slice(), 'masks': masks, 'io': io, 'changed': info['changed'] || null};
        this.aDevices[slot] = dev;
        return dev;
    }

    /**
     * getDevice()
     *
     * Returns the device and the register (dword) that the address register selects, if any.
     *
     * @this {PCI}
     * @returns {Object|null}
     */
    getDevice()
    {
        let addr = this.dwAddr;
        if (!(addr & PCI.ADDR_ENABLE) || (addr & 0x00FF0700)) return null;
        return this.aDevices[(addr >> 11) & 0x1f] || null;
    }

    /**
     * inAddr(port, addrFrom)
     *
     * @this {PCI}
     * @param {number} port
     * @param {number} [addrFrom]
     * @returns {number}
     */
    inAddr(port, addrFrom)
    {
        return this.dwAddr;
    }

    /**
     * outAddr(port, dw, addrFrom)
     *
     * @this {PCI}
     * @param {number} port
     * @param {number} dw
     * @param {number} [addrFrom]
     */
    outAddr(port, dw, addrFrom)
    {
        this.dwAddr = dw & (PCI.ADDR_ENABLE | 0x00FFFFFC);
    }

    /**
     * inData(port, addrFrom)
     *
     * @this {PCI}
     * @param {number} port
     * @param {number} [addrFrom]
     * @returns {number}
     */
    inData(port, addrFrom)
    {
        let dev = this.getDevice();
        if (!dev) return 0xff;
        return dev['config'][(this.dwAddr & 0xFC) + (port - PCI.PORT_DATA)];
    }

    /**
     * outData(port, b, addrFrom)
     *
     * @this {PCI}
     * @param {number} port
     * @param {number} b
     * @param {number} [addrFrom]
     */
    outData(port, b, addrFrom)
    {
        let dev = this.getDevice();
        if (dev) this.writeConfig(dev, (this.dwAddr & 0xFC) + (port - PCI.PORT_DATA), b);
    }

    /**
     * writeConfig(dev, reg, b)
     *
     * Writes the byte of a device's configuration space that the PC can change: the command register's low byte
     * (I/O, memory, and bus master enables), the cache line size, the latency timer, the BARs (keeping their
     * size and type bits), and the interrupt line; the rest are read-only (and status bits are never set, so
     * there are none to clear).  Then the device's 'changed' function, if any, is called.
     *
     * @this {PCI}
     * @param {Object} dev
     * @param {number} reg
     * @param {number} b
     */
    writeConfig(dev, reg, b)
    {
        let config = dev['config'];
        if (reg == 0x04) {
            config[reg] = b & (PCI.CMD.IO | PCI.CMD.MEM | PCI.CMD.MASTER);
        } else if (reg == 0x0C || reg == 0x0D || reg == 0x3C) {
            config[reg] = b;
        } else if (reg >= 0x10 && reg < 0x28) {
            let i = (reg - 0x10) >> 2, shift = (reg & 3) << 3;
            let mask = (dev['masks'][i] >> shift) & 0xff;
            config[reg] = (b & mask) | (!shift && dev['io'][i]? 1 : 0);
        } else {
            return;
        }
        if (dev['changed']) dev['changed'](reg);
    }

    /**
     * powerUp(data, fRepower)
     *
     * @this {PCI}
     * @param {Object|null} data
     * @param {boolean} [fRepower]
     * @returns {boolean} true if successful, false if failure
     */
    powerUp(data, fRepower)
    {
        if (!fRepower) {
            if (!data || !this.restore) {
                this.dwAddr = 0;
                this.host['config'] = this.host['initial'].slice();
            } else {
                if (!this.restore(data)) return false;
            }
        }
        return true;
    }

    /**
     * powerDown(fSave, fShutdown)
     *
     * @this {PCI}
     * @param {boolean} [fSave]
     * @param {boolean} [fShutdown]
     * @returns {Object|boolean} component state if fSave; otherwise, true if successful, false if failure
     */
    powerDown(fSave, fShutdown)
    {
        return fSave? this.save() : true;
    }

    /**
     * save()
     *
     * Saves the address register and the host bridge's configuration; every other device saves its own (see
     * addDevice()), so that it can restore its ports from it.
     *
     * @this {PCI}
     * @returns {Object}
     */
    save()
    {
        let state = new State(this);
        state.set(0, [this.dwAddr, this.host['config'].slice()]);
        return state.data();
    }

    /**
     * restore(data)
     *
     * @this {PCI}
     * @param {Object} data
     * @returns {boolean} true if successful, false if failure
     */
    restore(data)
    {
        this.dwAddr = data[0][0];
        this.host['config'] = data[0][1];
        return true;
    }

    /**
     * getLong(config, off)
     *
     * @param {Array.<number>} config
     * @param {number} off
     * @returns {number}
     */
    static getLong(config, off)
    {
        return config[off] | (config[off + 1] << 8) | (config[off + 2] << 16) | (config[off + 3] << 24);
    }

    /**
     * setLong(config, off, dw)
     *
     * @param {Array.<number>} config
     * @param {number} off
     * @param {number} dw
     */
    static setLong(config, off, dw)
    {
        for (let i = 0; i < 4; i++) config[off + i] = (dw >> (i << 3)) & 0xff;
    }

    /**
     * setWord(config, off, w)
     *
     * @param {Array.<number>} config
     * @param {number} off
     * @param {number} w
     */
    static setWord(config, off, w)
    {
        config[off] = w & 0xff;
        config[off + 1] = (w >> 8) & 0xff;
    }

    /**
     * PCI.init()
     *
     * This function operates on every HTML element of class "pci", extracting the JSON-encoded parameters for
     * the PCI constructor from the element's "data-value" attribute, invoking the constructor to create a PCI
     * component, and then binding any associated HTML controls to the new component.
     */
    static init()
    {
        let aePCI = Component.getElementsByClass(APPCLASS, "pci");
        for (let iPCI = 0; iPCI < aePCI.length; iPCI++) {
            let ePCI = aePCI[iPCI];
            let parms = Component.getComponentParms(ePCI);
            let pci = new PCI(parms);
            Component.bindComponentControls(pci, ePCI, APPCLASS);
        }
    }
}

/**
 * Initialize every PCI module on the page.
 */
WebLib.onInit(PCI.init);
