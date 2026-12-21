/**
 * @fileoverview Implements the PCx86 NE2000 (Novell NE2000 Ethernet adapter) component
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
 * The NE2000 component emulates a Novell NE2000: a National Semiconductor DP8390 network interface controller
 * (NIC), 16K of buffer memory (at NIC addresses 4000h-7FFFh), and a PROM with the card's Ethernet address,
 * which the PC reads and writes through the NIC's "remote DMA" data port (16 bits wide if the NIC's DCR selects
 * word transfers, and 8 bits otherwise, as on an NE1000 or an 8-bit slot).  The registers, at the base port
 * (300h by default), are:
 *
 *      00h         CR (command: STP, STA, TXP, remote DMA command, and register page)
 *      01h-0Fh     page 0, 1, or 2 registers (see the PAGE tables below)
 *      10h-17h     data port (remote DMA)
 *      18h-1Fh     reset port (reading it resets the NIC)
 *
 * The "network" is whatever binds to the component's exports (see bindConnection()): it gets every frame that
 * the PC transmits, and gives the PC frames with receiveFrame(), which the NIC stores in its receive ring (if it's
 * started and the frame is for us), and then signals with ISR bits (and the IRQ, if IMR enables them).  There's
 * no CRC, collisions, or timing: a transmission completes immediately.  Its messages are MESSAGE.SERIAL's, since
 * there's no free message bit for a component of its own.
 *
 * @class NE2000
 * @unrestricted (allows the class to define properties, both dot and named, outside of the constructor)
 */
export default class NE2000 extends Component {

    static PORT_DEFAULT = 0x300;
    static IRQ_DEFAULT  = 3;
    static MAC_DEFAULT  = [0x00, 0x00, 0xE8, 0x50, 0x43, 0x4A];     // a Novell-style address ending in "PCJ"

    static MEM_START    = 0x4000;
    static MEM_SIZE     = 0x4000;
    static FRAME_MIN    = 60;
    static FRAME_MAX    = 1514;

    static CR = {
        STP:        0x01,
        STA:        0x02,
        TXP:        0x04,
        RD:         0x38,       // remote DMA command
        RD_READ:    0x08,
        RD_WRITE:   0x10,
        RD_SEND:    0x18,
        RD_ABORT:   0x20,
        PS:         0xC0        // register page
    };

    static ISR = {
        PRX:        0x01,       // packet received
        PTX:        0x02,       // packet transmitted
        RXE:        0x04,
        TXE:        0x08,
        OVW:        0x10,       // receive buffer overwrite (ring full)
        CNT:        0x20,
        RDC:        0x40,       // remote DMA complete
        RST:        0x80        // reset (or stopped)
    };

    static RCR = {
        SEP:        0x01,
        AR:         0x02,
        AB:         0x04,       // accept broadcast
        AM:         0x08,       // accept multicast
        PRO:        0x10,       // promiscuous
        MON:        0x20        // monitor (don't store anything)
    };

    static DCR = {
        WTS:        0x01        // word transfers
    };

    static RSR_PRX = 0x01;
    static RSR_PHY = 0x20;      // multicast or broadcast
    static TSR_PTX = 0x01;

    /**
     * NE2000(parms)
     *
     * The NE2000 component has the following component-specific (parms) properties:
     *
     *      port: base I/O port (default 0x300)
     *      irq: interrupt (default 3)
     *      mac: Ethernet address (eg, "00:00:E8:50:43:4A", which is the default)
     *
     * @this {NE2000}
     * @param {Object} parms
     */
    constructor(parms)
    {
        super("NE2000", parms, MESSAGE.SERIAL);
        this.portBase = +parms['port'] || NE2000.PORT_DEFAULT;
        this.nIRQ = +parms['irq'] || NE2000.IRQ_DEFAULT;
        this.abMAC = NE2000.MAC_DEFAULT.slice();
        let mac = parms['mac'];
        if (mac) {
            let bytes = mac.split(/[:-]/).map((s) => parseInt(s, 16));
            if (bytes.length == 6 && bytes.every((b) => b >= 0 && b <= 255)) this.abMAC = bytes;
        }
        this.abMem = new Array(NE2000.MEM_SIZE).fill(0);
        this.connection = this.sendFrame = null;
        this.fIRQ = false;
        this['exports'] = {
            'bind': this.bindConnection,
            'receiveFrame': this.receiveFrame,
            'getMAC': this.getMAC
        };
    }

    /**
     * initBus(cmp, bus, cpu, dbg)
     *
     * @this {NE2000}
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
        let aIn = {}, aOut = {};
        for (let port = 0x00; port < 0x10; port++) {
            aIn[port] = function inReg(port, addrFrom) { return this.inReg(port - this.portBase); };
            aOut[port] = function outReg(port, bOut, addrFrom) { this.outReg(port - this.portBase, bOut); };
        }
        for (let port = 0x10; port < 0x18; port++) {
            aIn[port] = NE2000.prototype.inData;
            aOut[port] = NE2000.prototype.outData;
        }
        for (let port = 0x18; port < 0x20; port++) {
            aIn[port] = NE2000.prototype.inReset;
            aOut[port] = NE2000.prototype.outReset;
        }
        bus.addPortInputTable(this, aIn, this.portBase);
        bus.addPortOutputTable(this, aOut, this.portBase);
        this.printf(MESSAGE.NONE, "NE2000 at port %#06x, IRQ %d, address %s\n", this.portBase, this.nIRQ, this.getMAC().map((b) => ("0" + b.toString(16).toUpperCase()).slice(-2)).join(":"));
        this.setReady();
    }

    /**
     * bindConnection(connection, sendFrame)
     *
     * Binds the "network": sendFrame(frame) is called (with this set to connection) for every frame (an Array of
     * bytes, without CRC) that the PC transmits.
     *
     * @this {NE2000}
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
     * @this {NE2000}
     * @returns {Array.<number>}
     */
    getMAC()
    {
        return this.abMAC.slice();
    }

    /**
     * powerUp(data, fRepower)
     *
     * @this {NE2000}
     * @param {Object|null} data
     * @param {boolean} [fRepower]
     * @returns {boolean} true if successful, false if failure
     */
    powerUp(data, fRepower)
    {
        if (!fRepower) {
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
     * @this {NE2000}
     * @param {boolean} [fSave]
     * @param {boolean} [fShutdown]
     * @returns {Object|boolean} component state if fSave; otherwise, true if successful, false if failure
     */
    powerDown(fSave, fShutdown)
    {
        return fSave? this.save() : true;
    }

    /**
     * reset()
     *
     * @this {NE2000}
     */
    reset()
    {
        this.initState();
    }

    /**
     * save()
     *
     * @this {NE2000}
     * @returns {Object}
     */
    save()
    {
        let state = new State(this);
        state.set(0, [
            this.bCR, this.bISR, this.bIMR, this.bDCR, this.bTCR, this.bRCR, this.bPStart, this.bPStop, this.bBnry,
            this.bCurr, this.bTPSR, this.wTBCR, this.wRSAR, this.wRBCR, this.bRSR, this.bTSR, this.abPAR, this.abMAR,
            this.abMem.slice()
        ]);
        return state.data();
    }

    /**
     * restore(data)
     *
     * @this {NE2000}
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
     * @this {NE2000}
     * @param {Array} [data]
     * @returns {boolean}
     */
    initState(data)
    {
        if (!data) {
            data = [
                NE2000.CR.STP | NE2000.CR.RD_ABORT, NE2000.ISR.RST, 0, 0, 0, 0, 0x46, 0x80, 0x46,
                0x47, 0x40, 0, 0, 0, 0, 0, this.abMAC.slice(), new Array(8).fill(0),
                new Array(NE2000.MEM_SIZE).fill(0)
            ];
        }
        let i = 0;
        this.bCR = data[i++];
        this.bISR = data[i++];
        this.bIMR = data[i++];
        this.bDCR = data[i++];
        this.bTCR = data[i++];
        this.bRCR = data[i++];
        this.bPStart = data[i++];
        this.bPStop = data[i++];
        this.bBnry = data[i++];
        this.bCurr = data[i++];
        this.bTPSR = data[i++];
        this.wTBCR = data[i++];
        this.wRSAR = data[i++];
        this.wRBCR = data[i++];
        this.bRSR = data[i++];
        this.bTSR = data[i++];
        this.abPAR = data[i++];
        this.abMAR = data[i++];
        this.abMem = data[i++];
        this.updateIRQ();
        return true;
    }

    /**
     * inReg(reg)
     *
     * @this {NE2000}
     * @param {number} reg (0-15)
     * @returns {number}
     */
    inReg(reg)
    {
        let b = 0xff;
        if (!reg) return this.bCR;
        switch(this.bCR & NE2000.CR.PS) {
        case 0x00:
            switch(reg) {
            case 0x03: b = this.bBnry; break;
            case 0x04: b = this.bTSR; break;
            case 0x07: b = this.bISR; break;
            case 0x08: b = this.wRSAR & 0xff; break;
            case 0x09: b = this.wRSAR >> 8; break;
            case 0x0A: b = 0x50; break;             // (an RTL8019's ID bytes, "P" and "p")
            case 0x0B: b = 0x70; break;
            case 0x0C: b = this.bRSR; break;
            case 0x0D: case 0x0E: case 0x0F: b = 0; break;
            default: b = 0; break;
            }
            break;
        case 0x40:
            if (reg <= 6) {
                b = this.abPAR[reg - 1];
            } else if (reg == 7) {
                b = this.bCurr;
            } else {
                b = this.abMAR[reg - 8];
            }
            break;
        case 0x80:
            switch(reg) {
            case 0x01: b = this.bPStart; break;
            case 0x02: b = this.bPStop; break;
            case 0x04: b = this.bTPSR; break;
            case 0x0C: b = this.bRCR; break;
            case 0x0D: b = this.bTCR; break;
            case 0x0E: b = this.bDCR; break;
            case 0x0F: b = this.bIMR | 0x80; break;
            default: b = 0; break;
            }
            break;
        }
        this.printf(MESSAGE.PORT, "NE2000.inReg(%#04x): %#04x\n", reg, b);
        return b;
    }

    /**
     * outReg(reg, b)
     *
     * @this {NE2000}
     * @param {number} reg (0-15)
     * @param {number} b
     */
    outReg(reg, b)
    {
        this.printf(MESSAGE.PORT, "NE2000.outReg(%#04x,%#04x)\n", reg, b);
        if (!reg) {
            this.outCR(b);
            return;
        }
        switch(this.bCR & NE2000.CR.PS) {
        case 0x00:
            switch(reg) {
            case 0x01: this.bPStart = b; break;
            case 0x02: this.bPStop = b; break;
            case 0x03: this.bBnry = b; break;
            case 0x04: this.bTPSR = b; break;
            case 0x05: this.wTBCR = (this.wTBCR & 0xff00) | b; break;
            case 0x06: this.wTBCR = (this.wTBCR & 0xff) | (b << 8); break;
            case 0x07: this.bISR &= ~b & 0x7f; this.updateIRQ(); break;     // (writing 1s clears ISR bits, except RST)
            case 0x08: this.wRSAR = (this.wRSAR & 0xff00) | b; break;
            case 0x09: this.wRSAR = (this.wRSAR & 0xff) | (b << 8); break;
            case 0x0A: this.wRBCR = (this.wRBCR & 0xff00) | b; break;
            case 0x0B: this.wRBCR = (this.wRBCR & 0xff) | (b << 8); break;
            case 0x0C: this.bRCR = b; break;
            case 0x0D: this.bTCR = b; break;
            case 0x0E: this.bDCR = b; break;
            case 0x0F: this.bIMR = b & 0x7f; this.updateIRQ(); break;
            }
            break;
        case 0x40:
            if (reg <= 6) {
                this.abPAR[reg - 1] = b;
            } else if (reg == 7) {
                this.bCurr = b;
            } else {
                this.abMAR[reg - 8] = b;
            }
            break;
        case 0x80:
            break;
        }
    }

    /**
     * outCR(b)
     *
     * @this {NE2000}
     * @param {number} b
     */
    outCR(b)
    {
        if (b & NE2000.CR.STP) {
            b &= ~NE2000.CR.STA;
            this.bISR |= NE2000.ISR.RST;
        } else if (b & NE2000.CR.STA) {
            this.bISR &= ~NE2000.ISR.RST;
        }
        if (!(b & NE2000.CR.RD)) b |= NE2000.CR.RD_ABORT;
        this.bCR = b;
        if ((b & NE2000.CR.RD) == NE2000.CR.RD_SEND) {
            /**
             * "Send packet" reads the frame at BNRY, from its header (whose length and next page are in its 2nd-4th
             * bytes); we just set up a remote read of it, which is all that drivers use it for.
             */
            let addr = this.bBnry << 8;
            this.wRSAR = addr;
            this.wRBCR = this.readMem(addr + 2) | (this.readMem(addr + 3) << 8);
        }
        if ((b & (NE2000.CR.TXP | NE2000.CR.STA)) == (NE2000.CR.TXP | NE2000.CR.STA)) {
            this.transmit();
        }
        if (this.wRBCR == 0 && (b & NE2000.CR.RD) != NE2000.CR.RD_ABORT && (b & NE2000.CR.RD)) {
            this.bISR |= NE2000.ISR.RDC;
        }
        this.updateIRQ();
    }

    /**
     * transmit()
     *
     * @this {NE2000}
     */
    transmit()
    {
        let addr = this.bTPSR << 8;
        let len = this.wTBCR;
        let frame = [];
        for (let i = 0; i < len; i++) frame.push(this.readMem(addr + i));
        this.bCR &= ~NE2000.CR.TXP;
        this.bTSR = NE2000.TSR_PTX;
        this.bISR |= NE2000.ISR.PTX;
        this.printf(MESSAGE.SERIAL, "NE2000.transmit(%d bytes)\n", len);
        if (this.sendFrame && len) {
            this.sendFrame.call(this.connection, frame);
            this.cpu.yieldIO();     // (so that the answer can arrive soon)
        }
    }

    /**
     * receiveFrame(frame)
     *
     * Stores a frame from the network in the receive ring, unless the NIC is stopped, the frame isn't for us,
     * or there isn't room (in which case it sets ISR.OVW and drops the frame).
     *
     * @this {NE2000}
     * @param {Array.<number>|Uint8Array} frame
     * @returns {boolean} true if stored, false if not
     */
    receiveFrame(frame)
    {
        if ((this.bCR & NE2000.CR.STP) || !(this.bCR & NE2000.CR.STA) || (this.bRCR & NE2000.RCR.MON)) return false;
        if (frame.length < 6 || frame.length > NE2000.FRAME_MAX) return false;
        let fBroadcast = frame[0] == 0xff && frame[1] == 0xff && frame[2] == 0xff && frame[3] == 0xff && frame[4] == 0xff && frame[5] == 0xff;
        let fMulticast = !fBroadcast && (frame[0] & 0x01);
        if (!(this.bRCR & NE2000.RCR.PRO)) {
            if (fBroadcast) {
                if (!(this.bRCR & NE2000.RCR.AB)) return false;
            } else if (fMulticast) {
                if (!(this.bRCR & NE2000.RCR.AM)) return false;
            } else {
                for (let i = 0; i < 6; i++) {
                    if (frame[i] != this.abPAR[i]) return false;
                }
            }
        }
        let len = Math.max(frame.length, NE2000.FRAME_MIN);
        let total = len + 4;
        let nPages = (total + 255) >> 8;
        let start = this.bPStart, stop = this.bPStop;
        if (stop <= start) return false;
        /**
         * Like QEMU's emulation, we consider the ring full if the frame would reach BNRY.
         */
        let avail = (this.bBnry > this.bCurr)? this.bBnry - this.bCurr : (stop - start) - (this.bCurr - this.bBnry);
        if (avail <= nPages) {
            this.bISR |= NE2000.ISR.OVW;
            this.updateIRQ();
            return false;
        }
        let page = this.bCurr;
        let next = page + nPages;
        if (next >= stop) next -= (stop - start);
        let header = [NE2000.RSR_PRX | ((fBroadcast || fMulticast)? NE2000.RSR_PHY : 0), next, total & 0xff, total >> 8];
        let addr = page << 8;
        for (let i = 0; i < total; i++) {
            let b = i < 4? header[i] : (i - 4 < frame.length? frame[i - 4] : 0);
            this.writeMem(addr, b);
            if (++addr >= (stop << 8)) addr = start << 8;
        }
        this.bCurr = next;
        this.bRSR = header[0];
        this.bISR |= NE2000.ISR.PRX;
        this.updateIRQ();
        return true;
    }

    /**
     * readMem(addr)
     *
     * Reads NIC memory: the PROM (doubled, as on an NE2000) below 4000h, and RAM at 4000h-7FFFh.
     *
     * @this {NE2000}
     * @param {number} addr
     * @returns {number}
     */
    readMem(addr)
    {
        addr &= 0xffff;
        if (addr < 0x20) {
            let i = addr >> 1;
            return i < 6? this.abMAC[i] : (i >= 14? 0x57 : 0);
        }
        if (addr >= NE2000.MEM_START && addr < NE2000.MEM_START + NE2000.MEM_SIZE) {
            return this.abMem[addr - NE2000.MEM_START];
        }
        return 0xff;
    }

    /**
     * writeMem(addr, b)
     *
     * @this {NE2000}
     * @param {number} addr
     * @param {number} b
     */
    writeMem(addr, b)
    {
        addr &= 0xffff;
        if (addr >= NE2000.MEM_START && addr < NE2000.MEM_START + NE2000.MEM_SIZE) {
            this.abMem[addr - NE2000.MEM_START] = b;
        }
    }

    /**
     * stepDMA()
     *
     * Advances the remote DMA address (wrapping at PSTOP, as reads of the receive ring require) and count.
     *
     * @this {NE2000}
     */
    stepDMA()
    {
        this.wRSAR = (this.wRSAR + 1) & 0xffff;
        if (this.bPStop > this.bPStart && this.wRSAR == (this.bPStop << 8)) this.wRSAR = this.bPStart << 8;
        if (this.wRBCR) {
            this.wRBCR--;
            if (!this.wRBCR) {
                this.bISR |= NE2000.ISR.RDC;
                this.updateIRQ();
            }
        }
    }

    /**
     * inData(port, addrFrom)
     *
     * A word read of the data port arrives as two byte reads (of consecutive ports), so each read transfers one byte.
     *
     * @this {NE2000}
     * @param {number} port
     * @param {number} [addrFrom]
     * @returns {number}
     */
    inData(port, addrFrom)
    {
        let b = this.readMem(this.wRSAR);
        if (addrFrom !== undefined) this.stepDMA();
        return b;
    }

    /**
     * outData(port, bOut, addrFrom)
     *
     * @this {NE2000}
     * @param {number} port
     * @param {number} bOut
     * @param {number} [addrFrom]
     */
    outData(port, bOut, addrFrom)
    {
        this.writeMem(this.wRSAR, bOut);
        this.stepDMA();
    }

    /**
     * inReset(port, addrFrom)
     *
     * Reading the reset port resets the NIC (stopped, with ISR.RST set); the registers that a driver must set
     * are left alone.
     *
     * @this {NE2000}
     * @param {number} port
     * @param {number} [addrFrom]
     * @returns {number}
     */
    inReset(port, addrFrom)
    {
        if (addrFrom !== undefined) {
            this.bCR = NE2000.CR.STP | NE2000.CR.RD_ABORT;
            this.bISR = NE2000.ISR.RST;
            this.bIMR = 0;
            this.updateIRQ();
        }
        return 0;
    }

    /**
     * outReset(port, bOut, addrFrom)
     *
     * @this {NE2000}
     * @param {number} port
     * @param {number} bOut
     * @param {number} [addrFrom]
     */
    outReset(port, bOut, addrFrom)
    {
    }

    /**
     * updateIRQ()
     *
     * Changes the IRQ line only when the NIC's own request changes, so that it never clears another device's
     * request on a shared line (eg, COM2's, on IRQ 3).
     *
     * @this {NE2000}
     */
    updateIRQ()
    {
        let fIRQ = !!(this.bISR & this.bIMR & 0x7f);
        if (!this.chipset || fIRQ == this.fIRQ) return;
        this.fIRQ = fIRQ;
        if (fIRQ) {
            this.chipset.setIRR(this.nIRQ);
        } else {
            this.chipset.clearIRR(this.nIRQ);
        }
    }

    /**
     * NE2000.init()
     *
     * This function operates on every HTML element of class "ne2000", extracting the JSON-encoded parameters
     * for the NE2000 constructor from the element's "data-value" attribute, invoking the constructor to create
     * an NE2000 component, and then binding any associated HTML controls to the new component.
     */
    static init()
    {
        let aeNIC = Component.getElementsByClass(APPCLASS, "ne2000");
        for (let iNIC = 0; iNIC < aeNIC.length; iNIC++) {
            let eNIC = aeNIC[iNIC];
            let parms = Component.getComponentParms(eNIC);
            let nic = new NE2000(parms);
            Component.bindComponentControls(nic, eNIC, APPCLASS);
        }
    }
}

/**
 * Initialize every NE2000 module on the page.
 */
WebLib.onInit(NE2000.init);
