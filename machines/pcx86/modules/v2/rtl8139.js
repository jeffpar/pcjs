/**
 * @fileoverview Implements the PCx86 RTL8139 (Realtek RTL8139, D-Link DFE-530TX+) component
 * @author Jeff Parsons <Jeff@pcjs.org>
 * @copyright © 2012-2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * This file is part of PCjs, a computer emulation software project at <https://www.pcjs.org>.
 */

import MESSAGE from "./message.js";
import PCI from "./pci.js";
import Component from "../../../modules/v2/component.js";
import State from "../../../modules/v2/state.js";
import WebLib from "../../../modules/v2/weblib.js";
import { APPCLASS } from "./defines.js";

/**
 * The RTL8139 component emulates a D-Link DFE-530TX+ adapter: a Realtek RTL8139 Ethernet controller with D-Link's
 * PCI IDs (vendor 1186h, device 1300h) in a slot of the machine's PCI bus (see PCI), whose link is always up at
 * 100Mb.  The RTL8139 is a bus master: it reads each frame that the PC sends from one of 4 transmit buffers, and
 * stores the frames it receives, one after another, in a ring buffer (with physical addresses).  Its registers are
 * 256 bytes of I/O ports (BAR 0, at port D000h unless the PC moves it), which can be read and written a byte, a
 * word, or a dword at a time:
 *
 *      00h-05h     IDR (the Ethernet address)
 *      08h-0Fh     MAR (the multicast filter)
 *      10h-1Fh     TSD0-TSD3 (transmit status; a write sends a frame)
 *      20h-2Fh     TSAD0-TSAD3 (transmit addresses)
 *      30h-33h     RBSTART (receive buffer address)
 *      37h         CR (reset, receiver enable, transmitter enable, and receive buffer empty)
 *      38h-39h     CAPR (the PC's position in the receive buffer, less 16)
 *      3Ah-3Bh     CBR (the RTL8139's position)
 *      3Ch-3Dh     IMR (interrupt mask)
 *      3Eh-3Fh     ISR (interrupt status; writing 1s clears them)
 *      40h-43h     TCR (transmit configuration)
 *      44h-47h     RCR (receive configuration)
 *      4Ch-4Fh     MPC (missed frame count; any write clears it)
 *      50h-5Bh     9346CR, CONFIG0, CONFIG1, MSR, and so on (stored, but otherwise without effect)
 *      62h-6Dh     the PHY's basic mode registers (read-only)
 *
 * A frame is sent as soon as its TSD is written, so there are never any collisions or errors; there's no loopback,
 * no early receive, no timer, and no access to the serial EEPROM (the IDR and PCI registers have its contents).  The
 * connection is bound with the same exports as NE2000's ('bind', 'receiveFrame', and 'getMAC').
 *
 * @class RTL8139
 * @unrestricted (allows the class to define properties, both dot and named, outside of the constructor)
 */
export default class RTL8139 extends Component {

    static PORT_DEFAULT = 0xD000;
    static IRQ_DEFAULT  = 10;
    static MAC_DEFAULT  = [0x00, 0x50, 0xBA, 0x50, 0x43, 0x4A];     // a D-Link-style address ending in "PCJ"
    static REG_SIZE     = 256;
    static FRAME_MIN    = 60;
    static FRAME_MAX    = 1514;

    static REG = {
        MAR:        0x08,
        TSD:        0x10,
        TSAD:       0x20,
        RBSTART:    0x30,
        CR:         0x37,
        CAPR:       0x38,
        CBR:        0x3A,
        IMR:        0x3C,
        ISR:        0x3E,
        TCR:        0x40,
        RCR:        0x44,
        MPC:        0x4C,
        CR9346:     0x50,
        PHY:        0x62,
        PHY_END:    0x6E
    };

    static CR = {
        BUFE:       0x01,
        TE:         0x04,
        RE:         0x08,
        RST:        0x10
    };

    static INT = {              // ISR and IMR bits
        ROK:        0x0001,
        TOK:        0x0004,
        RXOVW:      0x0010
    };

    static TSD = {
        SIZE:       0x00001FFF,
        OWN:        0x00002000,
        TOK:        0x00008000
    };

    static RCR = {
        AAP:        0x01,       // accept every frame
        APM:        0x02,       // accept frames for our address
        AM:         0x04,       // accept multicasts (in the filter)
        AB:         0x08,       // accept broadcasts
        WRAP:       0x80        // a frame continues past the buffer's end
    };

    /**
     * RTL8139(parms)
     *
     * The RTL8139 component has the following component-specific (parms) properties:
     *
     *      port: base I/O port (default 0xD000), as a PCI BIOS might have assigned it
     *      irq: interrupt line (default 10)
     *      mac: Ethernet address (eg, "00:50:BA:50:43:4A", which is the default)
     *
     * @this {RTL8139}
     * @param {Object} parms
     */
    constructor(parms)
    {
        super("RTL8139", parms, MESSAGE.SERIAL);
        this.portBase = +parms['port'] || RTL8139.PORT_DEFAULT;
        this.nIRQ = +parms['irq'] || RTL8139.IRQ_DEFAULT;
        this.abMAC = RTL8139.MAC_DEFAULT.slice();
        let mac = parms['mac'];
        if (mac) {
            let bytes = mac.split(/[:-]/).map((s) => parseInt(s, 16));
            if (bytes.length == 6 && bytes.every((b) => b >= 0 && b <= 255)) this.abMAC = bytes;
        }
        this.connection = this.sendFrame = null;
        this.fIRQ = false;
        this.pciDev = null;
        this.aPortBases = [];
        this['exports'] = {
            'bind': this.bindConnection,
            'receiveFrame': this.receiveFrame,
            'getMAC': this.getMAC
        };
    }

    /**
     * initBus(cmp, bus, cpu, dbg)
     *
     * @this {RTL8139}
     * @param {Computer} cmp
     * @param {BusX86} bus
     * @param {CPUX86} cpu
     * @param {DebuggerX86} dbg
     */
    initBus(cmp, bus, cpu, dbg)
    {
        this.cmp = cmp;
        this.bus = bus;
        this.cpu = cpu;
        this.dbg = dbg;
        this.chipset = cmp.getMachineComponent("ChipSet");
        let pci = cmp.getMachineComponent("PCI");
        if (pci) {
            this.pciDev = pci.addDevice({
                'vendor': 0x1186, 'device': 0x1300, 'revision': 0x10, 'class': 0x020000, 'irq': this.nIRQ,
                'bars': [{'size': RTL8139.REG_SIZE, 'io': true, 'base': this.portBase}, {'size': 0x100}],
                'changed': (reg) => this.pciChanged(reg)
            });
        }
        if (!this.pciDev) {
            this.printf(MESSAGE.NONE, "RTL8139 has no PCI slot\n");
            return;
        }
        this.addPorts(this.portBase);
        this.printf(MESSAGE.NONE, "RTL8139 at port %#06x, IRQ %d, address %s\n", this.portBase, this.nIRQ, this.getMAC().map((b) => ("0" + b.toString(16).toUpperCase()).slice(-2)).join(":"));
        this.setReady();
    }

    /**
     * addPorts(base)
     *
     * Adds the adapter's ports at a base, unless they're already there (from an earlier BAR setting); the handlers
     * ignore any port that isn't in the current BAR's range.
     *
     * @this {RTL8139}
     * @param {number} base
     */
    addPorts(base)
    {
        if (this.aPortBases.indexOf(base) >= 0) return;
        let aIn = {}, aOut = {};
        for (let port = 0; port < RTL8139.REG_SIZE; port++) {
            aIn[port] = RTL8139.prototype.inReg;
            aOut[port] = RTL8139.prototype.outReg;
        }
        this.bus.addPortInputTable(this, aIn, base);
        this.bus.addPortOutputTable(this, aOut, base);
        this.aPortBases.push(base);
    }

    /**
     * pciChanged(reg)
     *
     * Called by PCI after the PC changes a configuration register: when BAR 0 changes, the adapter's ports move.
     *
     * @this {RTL8139}
     * @param {number} reg
     */
    pciChanged(reg)
    {
        if (reg >= 0x10 && reg < 0x14) {
            let base = this.getIOBase();
            if (base) this.addPorts(base);
        }
    }

    /**
     * getIOBase()
     *
     * @this {RTL8139}
     * @returns {number} (0 if the adapter's ports aren't decoded)
     */
    getIOBase()
    {
        let config = this.pciDev['config'];
        if (!(config[0x04] & PCI.CMD.IO)) return 0;
        return PCI.getLong(config, 0x10) & 0xFFFC;
    }

    /**
     * bindConnection(connection, sendFrame)
     *
     * Binds the "network": sendFrame(frame) is called (with this set to connection) for every frame (an Array of
     * bytes, without CRC) that the PC transmits.
     *
     * @this {RTL8139}
     * @param {Object} connection
     * @param {function(Array.<number>)} sendFrame
     * @returns {boolean}
     */
    bindConnection(connection, sendFrame)
    {
        if (this.connection) return false;
        this.connection = connection;
        this.sendFrame = sendFrame;
        return true;
    }

    /**
     * getMAC()
     *
     * @this {RTL8139}
     * @returns {Array.<number>}
     */
    getMAC()
    {
        return this.abMAC.slice();
    }

    /**
     * powerUp(data, fRepower)
     *
     * @this {RTL8139}
     * @param {Object|null} data
     * @param {boolean} [fRepower]
     * @returns {boolean} true if successful, false if failure
     */
    powerUp(data, fRepower)
    {
        if (!fRepower && this.pciDev) {
            if (!data || !this.restore) {
                this.reset();
            } else {
                if (!this.restore(data)) return false;
            }
        }
        return true;
    }

    /**
     * powerDown(fSave, fShutdown)
     *
     * @this {RTL8139}
     * @param {boolean} [fSave]
     * @param {boolean} [fShutdown]
     * @returns {Object|boolean} component state if fSave; otherwise, true if successful, false if failure
     */
    powerDown(fSave, fShutdown)
    {
        return fSave && this.pciDev? this.save() : true;
    }

    /**
     * reset()
     *
     * @this {RTL8139}
     */
    reset()
    {
        this.pciDev['config'] = this.pciDev['initial'].slice();
        this.initState();
    }

    /**
     * save()
     *
     * @this {RTL8139}
     * @returns {Object}
     */
    save()
    {
        let state = new State(this);
        state.set(0, [this.abRegs, this.offRx, this.cMissed, this.pciDev['config'].slice()]);
        return state.data();
    }

    /**
     * restore(data)
     *
     * @this {RTL8139}
     * @param {Object} data
     * @returns {boolean} true if successful, false if failure
     */
    restore(data)
    {
        return this.initState(data[0]);
    }

    /**
     * initState(data)
     *
     * Without data, this is the state after a reset: the address, every transmit buffer free, an empty receive buffer
     * (CAPR is 16 less than the position, so it's FFF0h), and the PHY's registers for a 100Mb link.
     *
     * @this {RTL8139}
     * @param {Array} [data]
     * @returns {boolean}
     */
    initState(data)
    {
        if (data) {
            this.abRegs = data[0];
            this.offRx = data[1];
            this.cMissed = data[2];
            this.pciDev['config'] = data[3];
            let base = this.getIOBase();
            if (base) this.addPorts(base);
        } else {
            this.abRegs = new Array(RTL8139.REG_SIZE).fill(0);
            this.offRx = this.cMissed = 0;
            for (let i = 0; i < 6; i++) this.abRegs[i] = this.abMAC[i];
            for (let i = 0; i < 4; i++) this.setReg(RTL8139.REG.TSD + i * 4, 4, RTL8139.TSD.OWN);
            this.setReg(RTL8139.REG.CAPR, 2, 0xFFF0);
            this.setReg(RTL8139.REG.TCR, 4, 0x74000000);        // (hardware version: an RTL8139C)
            let awPHY = [0x3100, 0x782D, 0x01E1, 0x45E1, 0x0001, 0x0000];
            for (let i = 0; i < awPHY.length; i++) this.setReg(RTL8139.REG.PHY + i * 2, 2, awPHY[i]);
        }
        this.updateIRQ();
        return true;
    }

    /**
     * getReg(off, size)
     *
     * @this {RTL8139}
     * @param {number} off
     * @param {number} size (in bytes)
     * @returns {number}
     */
    getReg(off, size)
    {
        let n = 0;
        for (let i = size - 1; i >= 0; i--) n = n * 256 + this.abRegs[off + i];
        return n;
    }

    /**
     * setReg(off, size, n)
     *
     * @this {RTL8139}
     * @param {number} off
     * @param {number} size (in bytes)
     * @param {number} n
     */
    setReg(off, size, n)
    {
        for (let i = 0; i < size; i++) this.abRegs[off + i] = (n >>> (i << 3)) & 0xff;
    }

    /**
     * inReg(port, addrFrom)
     *
     * @this {RTL8139}
     * @param {number} port
     * @param {number} [addrFrom]
     * @returns {number}
     */
    inReg(port, addrFrom)
    {
        let base = this.getIOBase(), off = port - base;
        if (!base || off < 0 || off >= RTL8139.REG_SIZE) return 0xff;
        switch(off) {
        case RTL8139.REG.CR:
            return this.abRegs[off] | (this.getUsed()? 0 : RTL8139.CR.BUFE);
        case RTL8139.REG.CBR:
        case RTL8139.REG.CBR + 1:
            return (this.offRx >> ((off - RTL8139.REG.CBR) << 3)) & 0xff;
        case RTL8139.REG.MPC:
        case RTL8139.REG.MPC + 1:
        case RTL8139.REG.MPC + 2:
            return (this.cMissed >> ((off - RTL8139.REG.MPC) << 3)) & 0xff;
        default:
            return this.abRegs[off];
        }
    }

    /**
     * outReg(port, bOut, addrFrom)
     *
     * A word or dword write arrives as byte writes, lowest first, so a register that does something when it's
     * written (a TSD) acts on its last byte.
     *
     * @this {RTL8139}
     * @param {number} port
     * @param {number} bOut
     * @param {number} [addrFrom]
     */
    outReg(port, bOut, addrFrom)
    {
        const REG = RTL8139.REG;
        let base = this.getIOBase(), off = port - base;
        if (!base || off < 0 || off >= RTL8139.REG_SIZE) return;
        if (off == REG.CR) {
            if (bOut & RTL8139.CR.RST) {
                this.initState();
                return;
            }
            let bPrev = this.abRegs[off];
            this.abRegs[off] = bOut & (RTL8139.CR.TE | RTL8139.CR.RE);
            if ((bOut & ~bPrev) & RTL8139.CR.RE) {              // enabling the receiver empties its buffer
                this.offRx = 0;
                this.setReg(REG.CAPR, 2, 0xFFF0);
            }
        } else if (off == REG.ISR || off == REG.ISR + 1) {
            this.abRegs[off] &= ~bOut;
            this.updateIRQ();
        } else if (off == REG.IMR || off == REG.IMR + 1) {
            this.abRegs[off] = bOut;
            this.updateIRQ();
        } else if (off >= REG.MPC && off < REG.MPC + 4) {
            this.cMissed = 0;
        } else if (off == REG.CBR || off == REG.CBR + 1 || off >= REG.PHY && off < REG.PHY_END) {
            return;                                             // read-only
        } else if (off >= REG.TCR && off < REG.RCR + 4 && !(this.abRegs[REG.CR] & (off < REG.RCR? RTL8139.CR.TE : RTL8139.CR.RE))) {
            return;                                             // TCR and RCR can be changed only when enabled
        } else if (off < 6 && (this.abRegs[REG.CR9346] & 0xC0) != 0xC0) {
            return;                                             // the address is write-protected
        } else {
            this.abRegs[off] = bOut;
            if (off >= REG.TSD && off < REG.TSAD && (off & 3) == 3) this.transmit((off - REG.TSD) >> 2);
        }
    }

    /**
     * transmit(i)
     *
     * Sends the frame in transmit buffer i, whose TSD was just written with its size (and the OWN bit clear).
     *
     * @this {RTL8139}
     * @param {number} i
     */
    transmit(i)
    {
        const REG = RTL8139.REG;
        let tsd = this.getReg(REG.TSD + i * 4, 4);
        if ((tsd & RTL8139.TSD.OWN) || !(this.abRegs[REG.CR] & RTL8139.CR.TE) || !this.isMaster()) return;
        let addr = this.getReg(REG.TSAD + i * 4, 4);
        let count = Math.min(tsd & RTL8139.TSD.SIZE, RTL8139.FRAME_MAX);
        let frame = [];
        for (let j = 0; j < count; j++) frame.push(this.bus.getByte(addr + j));
        this.setReg(REG.TSD + i * 4, 4, (tsd | RTL8139.TSD.OWN | RTL8139.TSD.TOK) >>> 0);
        this.setISR(RTL8139.INT.TOK);
        if (count < RTL8139.FRAME_MIN) {
            this.printf(MESSAGE.SERIAL, "RTL8139 sent a short frame (%d bytes)\n", count);
        }
        if (this.sendFrame) {
            this.sendFrame.call(this.connection, frame);
            this.cpu.yieldIO();     // (so that the answer can arrive soon)
        }
    }

    /**
     * getSize()
     *
     * @this {RTL8139}
     * @returns {number} size of the receive buffer (8K, 16K, 32K, or 64K), from RCR
     */
    getSize()
    {
        return 8192 << ((this.abRegs[RTL8139.REG.RCR + 1] >> 3) & 3);
    }

    /**
     * getUsed()
     *
     * @this {RTL8139}
     * @returns {number} bytes of the receive buffer that the PC hasn't read yet
     */
    getUsed()
    {
        let size = this.getSize();
        return (this.offRx - (this.getReg(RTL8139.REG.CAPR, 2) + 16) + 0x20000) & (size - 1);
    }

    /**
     * receiveFrame(frame)
     *
     * Stores a frame from the network in the receive buffer (padding it to the minimum length), after its status and
     * its length (including a CRC, which is always zero), unless the receiver is disabled, the frame isn't for us, or
     * there isn't room for it (in which case it's counted as missed).
     *
     * @this {RTL8139}
     * @param {Array.<number>|Uint8Array} frame
     * @returns {boolean} true if stored, false if not
     */
    receiveFrame(frame)
    {
        const REG = RTL8139.REG, RCR = RTL8139.RCR;
        if (!this.pciDev || frame.length < 6 || frame.length > RTL8139.FRAME_MAX) return false;
        if (!(this.abRegs[REG.CR] & RTL8139.CR.RE)) return false;
        let rcr = this.abRegs[REG.RCR], status;
        if (frame[0] == 0xff && frame[1] == 0xff && frame[2] == 0xff && frame[3] == 0xff && frame[4] == 0xff && frame[5] == 0xff) {
            if (!(rcr & (RCR.AB | RCR.AAP))) return false;
            status = 0x2001;                                    // a good broadcast
        } else if (frame[0] & 0x01) {
            if (!(rcr & RCR.AAP) && !((rcr & RCR.AM) && this.inFilter(frame))) return false;
            status = 0x8001;                                    // a good multicast
        } else {
            let fMatch = true;
            for (let i = 0; i < 6; i++) {
                if (frame[i] != this.abRegs[i]) fMatch = false;
            }
            if (!(rcr & RCR.AAP) && !(fMatch && (rcr & RCR.APM))) return false;
            status = fMatch? 0x4001 : 0x0001;                   // a good frame (for our address)
        }
        let size = this.getSize();
        let count = Math.max(frame.length, RTL8139.FRAME_MIN) + 4;
        let total = (count + 4 + 3) & ~3;
        if (!this.isMaster() || this.getUsed() + total >= size) {
            this.cMissed = (this.cMissed + 1) & 0xffffff;
            this.setISR(RTL8139.INT.RXOVW);
            return false;
        }
        let addr = this.getReg(REG.RBSTART, 4);
        let off = this.offRx, fWrap = !!(rcr & RCR.WRAP) && size < 65536;
        let ab = [status & 0xff, status >> 8, count & 0xff, count >> 8];
        for (let i = 0; i < total; i++) {
            let b = i < 4? ab[i] : (i - 4 < frame.length? frame[i - 4] : 0);
            this.bus.setByte(addr + (fWrap? off + i : (off + i) & (size - 1)), b);
        }
        this.offRx = (off + total) & (size - 1);
        this.setISR(RTL8139.INT.ROK);
        return true;
    }

    /**
     * inFilter(frame)
     *
     * @this {RTL8139}
     * @param {Array.<number>|Uint8Array} frame
     * @returns {boolean} true if the multicast filter has the frame's address (the top 6 bits of its CRC)
     */
    inFilter(frame)
    {
        let crc = -1;
        for (let i = 0; i < 6; i++) {
            for (let b = frame[i], j = 0; j < 8; j++, b >>= 1) {
                crc = (crc << 1) ^ (((crc >>> 31) ^ (b & 1))? 0x04C11DB7 : 0);
            }
        }
        let bit = crc >>> 26;
        return !!(this.abRegs[RTL8139.REG.MAR + (bit >> 3)] & (1 << (bit & 7)));
    }

    /**
     * isMaster()
     *
     * @this {RTL8139}
     * @returns {boolean} true if the PC has enabled bus mastering (without it, the RTL8139 can't reach memory)
     */
    isMaster()
    {
        return !!(this.pciDev['config'][0x04] & PCI.CMD.MASTER);
    }

    /**
     * setISR(bits)
     *
     * @this {RTL8139}
     * @param {number} bits
     */
    setISR(bits)
    {
        this.setReg(RTL8139.REG.ISR, 2, this.getReg(RTL8139.REG.ISR, 2) | bits);
        this.updateIRQ();
    }

    /**
     * updateIRQ()
     *
     * The RTL8139 requests an interrupt while any ISR bit that IMR doesn't mask is set.  Like NE2000, it changes the
     * IRQ line only when its own request changes.
     *
     * @this {RTL8139}
     */
    updateIRQ()
    {
        let fIRQ = !!(this.getReg(RTL8139.REG.ISR, 2) & this.getReg(RTL8139.REG.IMR, 2));
        if (!this.chipset || fIRQ == this.fIRQ) return;
        this.fIRQ = fIRQ;
        if (fIRQ) {
            this.chipset.setIRR(this.nIRQ);
        } else {
            this.chipset.clearIRR(this.nIRQ);
        }
    }

    /**
     * RTL8139.init()
     *
     * This function operates on every HTML element of class "rtl8139", extracting the JSON-encoded parameters
     * for the RTL8139 constructor from the element's "data-value" attribute, invoking the constructor to create
     * an RTL8139 component, and then binding any associated HTML controls to the new component.
     */
    static init()
    {
        let aeNIC = Component.getElementsByClass(APPCLASS, "rtl8139");
        for (let iNIC = 0; iNIC < aeNIC.length; iNIC++) {
            let eNIC = aeNIC[iNIC];
            let parms = Component.getComponentParms(eNIC);
            let nic = new RTL8139(parms);
            Component.bindComponentControls(nic, eNIC, APPCLASS);
        }
    }
}

/**
 * Initialize every RTL8139 module on the page.
 */
WebLib.onInit(RTL8139.init);
