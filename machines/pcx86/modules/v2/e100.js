/**
 * @fileoverview Implements the PCx86 E100 (Intel EtherExpress PRO/100, 82557) component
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
 * The E100 component emulates an Intel EtherExpress PRO/100 adapter: an 82557 Ethernet controller (PCI vendor
 * 8086h, device 1229h) in a slot of the machine's PCI bus (see PCI), with a 64-word serial EEPROM (93C46) that
 * holds its Ethernet address, and an 82555 PHY whose link is always up at 100Mb.  The 82557 is a bus master:
 * the PC gives it lists of command blocks (CBs) and receive frame descriptors (RFDs) in its own memory, which
 * the 82557 reads and writes (with physical addresses).  Its control/status registers (CSR) are 32 bytes of
 * I/O ports (BAR 1, at port C000h unless the PC moves it), which can be read and written a byte, a word, or a
 * dword at a time:
 *
 *      00h         SCB status (CU and RU states) and STAT/ACK (interrupt causes; writing 1s acknowledges them)
 *      02h         SCB command (CU and RU commands) and interrupt mask
 *      04h         SCB general pointer (an address or offset for a command)
 *      08h         PORT (software reset, self-test, selective reset, and dump)
 *      0Eh         EEPROM control (EESK, EECS, EEDI, and EEDO bits)
 *      10h         MDI control (PHY register reads and writes)
 *
 * The command unit (CU) executes every command in a list as soon as it's started (or resumed), so a CB is
 * complete when the command that started it has been accepted (the command byte reads zero); there's no CRC,
 * collisions, or timing.  The commands are NOP, individual address (IA) setup, configure (of which the
 * promiscuous, broadcast disable, padding, and multicast all bits matter), multicast setup, transmit (simplified
 * or flexible mode, with a TBD array), load microcode, dump, and diagnose.  The receive unit (RU) fills
 * simplified RFDs, one frame each; flexible RFDs (with RBDs) aren't supported.  BAR 0 (the memory-mapped CSR)
 * and BAR 2 (the flash) can be assigned, but neither is decoded, so drivers must use the I/O ports.
 *
 * The "network" is whatever binds to the component's exports (see bindConnection()), which are the same as
 * NE2000's: it gets every frame that the PC transmits, and gives the PC frames with receiveFrame().
 *
 * @class E100
 * @unrestricted (allows the class to define properties, both dot and named, outside of the constructor)
 */
export default class E100 extends Component {

    static PORT_DEFAULT = 0xC000;
    static IRQ_DEFAULT  = 11;
    static MAC_DEFAULT  = [0x00, 0xA0, 0xC9, 0x50, 0x43, 0x4A];     // an Intel-style address ending in "PCJ"
    static CSR_SIZE     = 32;
    static FRAME_MIN    = 60;
    static FRAME_MAX    = 1514;

    static CU = {               // CU states (SCB status bits 6-7)
        IDLE:       0,
        SUSPENDED:  1,
        ACTIVE:     2
    };

    static RU = {               // RU states (SCB status bits 2-5)
        IDLE:       0,
        SUSPENDED:  1,
        NORES:      2,
        READY:      4
    };

    static STAT = {             // SCB STAT/ACK bits
        FCP:        0x01,
        ER:         0x02,
        SWI:        0x04,
        MDI:        0x08,
        RNR:        0x10,
        CNA:        0x20,
        FR:         0x40,
        CX:         0x80
    };

    static MASK = {             // SCB interrupt mask bits
        M:          0x01,
        SI:         0x02
    };

    static CB = {               // CB status and command bits
        C:          0x8000,
        OK:         0x2000,
        EL:         0x8000,
        S:          0x4000,
        I:          0x2000,
        SF:         0x0008,
        CMD:        0x0007
    };

    static EE = {               // EEPROM control bits
        SK:         0x01,
        CS:         0x02,
        DI:         0x04,
        DO:         0x08
    };

    static EE_ADDR_BITS = 6;
    static EE_WORDS     = 64;
    static DUMP_SIZE    = 16;   // statistical counters (dwords) that the 82557 dumps
    static DUMP_RXRES   = 12;   // the receive resource errors counter

    /**
     * E100(parms)
     *
     * The E100 component has the following component-specific (parms) properties:
     *
     *      port: base I/O port of the CSR (default 0xC000), as a PCI BIOS might have assigned it
     *      irq: interrupt line (default 11)
     *      mac: Ethernet address (eg, "00:A0:C9:50:43:4A", which is the default)
     *
     * @this {E100}
     * @param {Object} parms
     */
    constructor(parms)
    {
        super("E100", parms, MESSAGE.SERIAL);
        this.portBase = +parms['port'] || E100.PORT_DEFAULT;
        this.nIRQ = +parms['irq'] || E100.IRQ_DEFAULT;
        this.abMAC = E100.MAC_DEFAULT.slice();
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
     * @this {E100}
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
                'vendor': 0x8086, 'device': 0x1229, 'revision': 0x03, 'class': 0x020000, 'irq': this.nIRQ,
                'bars': [{'size': 0x1000}, {'size': E100.CSR_SIZE, 'io': true, 'base': this.portBase}, {'size': 0x100000}],
                'changed': (reg) => this.pciChanged(reg)
            });
        }
        if (!this.pciDev) {
            this.printf(MESSAGE.NONE, "E100 has no PCI slot\n");
            return;
        }
        this.addPorts(this.portBase);
        this.printf(MESSAGE.NONE, "E100 at port %#06x, IRQ %d, address %s\n", this.portBase, this.nIRQ, this.getMAC().map((b) => ("0" + b.toString(16).toUpperCase()).slice(-2)).join(":"));
        this.setReady();
    }

    /**
     * addPorts(base)
     *
     * Adds the CSR's ports at a base, unless they're already there (from an earlier BAR setting); the handlers
     * ignore any port that isn't in the current BAR's range.
     *
     * @this {E100}
     * @param {number} base
     */
    addPorts(base)
    {
        if (this.aPortBases.indexOf(base) >= 0) return;
        let aIn = {}, aOut = {};
        for (let port = 0; port < E100.CSR_SIZE; port++) {
            aIn[port] = E100.prototype.inCSR;
            aOut[port] = E100.prototype.outCSR;
        }
        this.bus.addPortInputTable(this, aIn, base);
        this.bus.addPortOutputTable(this, aOut, base);
        this.aPortBases.push(base);
    }

    /**
     * pciChanged(reg)
     *
     * Called by PCI after the PC changes a configuration register: when BAR 1 changes, the CSR's ports move.
     *
     * @this {E100}
     * @param {number} reg
     */
    pciChanged(reg)
    {
        if (reg >= 0x14 && reg < 0x18) {
            let base = this.getIOBase();
            if (base) this.addPorts(base);
        }
    }

    /**
     * getIOBase()
     *
     * @this {E100}
     * @returns {number} (0 if the CSR's ports aren't decoded)
     */
    getIOBase()
    {
        let config = this.pciDev['config'];
        if (!(config[0x04] & PCI.CMD.IO)) return 0;
        return PCI.getLong(config, 0x14) & 0xFFFC;
    }

    /**
     * bindConnection(connection, sendFrame)
     *
     * Binds the "network": sendFrame(frame) is called (with this set to connection) for every frame (an Array of
     * bytes, without CRC) that the PC transmits.
     *
     * @this {E100}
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
     * @this {E100}
     * @returns {Array.<number>}
     */
    getMAC()
    {
        return this.abMAC.slice();
    }

    /**
     * powerUp(data, fRepower)
     *
     * @this {E100}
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
     * @this {E100}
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
     * @this {E100}
     */
    reset()
    {
        this.pciDev['config'] = this.pciDev['initial'].slice();
        this.initState();
    }

    /**
     * save()
     *
     * @this {E100}
     * @returns {Object}
     */
    save()
    {
        let state = new State(this);
        state.set(0, [
            this.cuState, this.ruState, this.bStat, this.bMask, this.dwPointer, this.dwPort, this.dwMDI,
            this.cuBase, this.ruBase, this.cbNext, this.rfdNext, this.dumpAddr, this.abConfig, this.abIA,
            this.aMulticast, this.aCounters, this.awEEPROM, this.bEECtrl, this.eeState, this.eeBits,
            this.eeCount, this.eeAddr, this.eeData, this.fEEDO, this.fEEWrite, this.awPHY,
            this.pciDev['config'].slice()
        ]);
        return state.data();
    }

    /**
     * restore(data)
     *
     * @this {E100}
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
     * @this {E100}
     * @param {Array} [data]
     * @returns {boolean}
     */
    initState(data)
    {
        if (!data) {
            this.awEEPROM = this.awEEPROM || this.initEEPROM();
            data = [
                E100.CU.IDLE, E100.RU.IDLE, 0, E100.MASK.M, 0, 0, 0, 0, 0, 0, 0, 0, E100.initConfig(),
                [0, 0, 0, 0, 0, 0], [], new Array(E100.DUMP_SIZE).fill(0), this.awEEPROM, 0, 0, 0, 0, 0, 0,
                true, false, [0x3000, 0x782D, 0x02A8, 0x0154, 0x01E1, 0x45E1, 0x0001], null
            ];
        }
        let i = 0;
        this.cuState = data[i++];
        this.ruState = data[i++];
        this.bStat = data[i++];
        this.bMask = data[i++];
        this.dwPointer = data[i++];
        this.dwPort = data[i++];
        this.dwMDI = data[i++];
        this.cuBase = data[i++];
        this.ruBase = data[i++];
        this.cbNext = data[i++];
        this.rfdNext = data[i++];
        this.dumpAddr = data[i++];
        this.abConfig = data[i++];
        this.abIA = data[i++];
        this.aMulticast = data[i++];
        this.aCounters = data[i++];
        this.awEEPROM = data[i++];
        this.bEECtrl = data[i++];
        this.eeState = data[i++];
        this.eeBits = data[i++];
        this.eeCount = data[i++];
        this.eeAddr = data[i++];
        this.eeData = data[i++];
        this.fEEDO = data[i++];
        this.fEEWrite = data[i++];
        this.awPHY = data[i++];
        let config = data[i++];
        if (config) {
            this.pciDev['config'] = config;
            let base = this.getIOBase();
            if (base) this.addPorts(base);
        }
        this.updateIRQ();
        return true;
    }

    /**
     * initConfig()
     *
     * Returns the 82557's configuration bytes after a reset (as the configure command's default values).
     *
     * @returns {Array.<number>}
     */
    static initConfig()
    {
        return [0x16, 0x08, 0x00, 0x00, 0x00, 0x00, 0x32, 0x03, 0x01, 0x00, 0x2E, 0x00,
                0x60, 0x00, 0xF2, 0x48, 0x00, 0x40, 0xF2, 0x80, 0x3F, 0x05];
    }

    /**
     * initEEPROM()
     *
     * Returns the EEPROM's 64 words: the Ethernet address (words 0-2, low byte first), the compatibility and
     * PHY words that drivers check (word 3: no 82503 PHY; word 6: an 82555 at PHY address 1), and a checksum
     * (word 63) that makes the sum of every word BABAh.
     *
     * @this {E100}
     * @returns {Array.<number>}
     */
    initEEPROM()
    {
        let aw = new Array(E100.EE_WORDS).fill(0);
        for (let i = 0; i < 3; i++) aw[i] = this.abMAC[i * 2] | (this.abMAC[i * 2 + 1] << 8);
        aw[3] = 0x0203;
        aw[5] = 0x0201;
        aw[6] = 0x0701;
        let sum = 0;
        for (let i = 0; i < E100.EE_WORDS - 1; i++) sum += aw[i];
        aw[E100.EE_WORDS - 1] = (0xBABA - sum) & 0xffff;
        return aw;
    }

    /**
     * inCSR(port, addrFrom)
     *
     * @this {E100}
     * @param {number} port
     * @param {number} [addrFrom]
     * @returns {number}
     */
    inCSR(port, addrFrom)
    {
        let off = port - this.getIOBase();
        if (off < 0 || off >= E100.CSR_SIZE || !this.getIOBase()) return 0xff;
        switch(off) {
        case 0x00:
            return (this.cuState << 6) | (this.ruState << 2);
        case 0x01:
            return this.bStat;
        case 0x02:
            return 0;                       // every command is accepted at once
        case 0x03:
            return this.bMask;
        case 0x04: case 0x05: case 0x06: case 0x07:
            return (this.dwPointer >>> ((off - 0x04) << 3)) & 0xff;
        case 0x0E:
            return (this.bEECtrl & ~E100.EE.DO) | (this.fEEDO? E100.EE.DO : 0);
        case 0x10: case 0x11: case 0x12: case 0x13:
            return (this.dwMDI >>> ((off - 0x10) << 3)) & 0xff;
        default:
            return 0;
        }
    }

    /**
     * outCSR(port, bOut, addrFrom)
     *
     * A word or dword write arrives as byte writes, lowest first, so a register that does something when it's
     * written (PORT and MDI) acts on its last byte, and the command byte acts at once.
     *
     * @this {E100}
     * @param {number} port
     * @param {number} bOut
     * @param {number} [addrFrom]
     */
    outCSR(port, bOut, addrFrom)
    {
        let off = port - this.getIOBase();
        if (off < 0 || off >= E100.CSR_SIZE || !this.getIOBase()) return;
        let shift;
        switch(off) {
        case 0x01:
            this.bStat &= ~bOut;
            this.updateIRQ();
            break;
        case 0x02:
            this.command(bOut);
            break;
        case 0x03:
            this.bMask = bOut & ~E100.MASK.SI;
            if (bOut & E100.MASK.SI) this.bStat |= E100.STAT.SWI;
            this.updateIRQ();
            break;
        case 0x04: case 0x05: case 0x06: case 0x07:
            shift = (off - 0x04) << 3;
            this.dwPointer = ((this.dwPointer & ~(0xff << shift)) | (bOut << shift)) >>> 0;
            break;
        case 0x08: case 0x09: case 0x0A: case 0x0B:
            shift = (off - 0x08) << 3;
            this.dwPort = ((this.dwPort & ~(0xff << shift)) | (bOut << shift)) >>> 0;
            if (off == 0x0B) this.port(this.dwPort);
            break;
        case 0x0E:
            this.writeEEPROM(bOut);
            break;
        case 0x10: case 0x11: case 0x12: case 0x13:
            shift = (off - 0x10) << 3;
            this.dwMDI = ((this.dwMDI & ~(0xff << shift)) | (bOut << shift)) >>> 0;
            if (off == 0x13) this.mdi();
            break;
        }
    }

    /**
     * port(dw)
     *
     * Performs a PORT function: a software reset (0), a self-test (1) that stores its signature and a result
     * of zero (passed) at the address in bits 4-31, a selective reset (2), which idles the CU and RU but keeps
     * the configuration, or a dump (3), which stores only the dump's completion word.
     *
     * @this {E100}
     * @param {number} dw
     */
    port(dw)
    {
        let addr = dw & ~0xF;
        switch(dw & 0xF) {
        case 0:
            this.initState();
            break;
        case 1:
            if (this.isMaster()) {
                this.setLong(addr, 0x0000A5A5);
                this.setLong(addr + 4, 0);
            }
            break;
        case 2:
            this.cuState = E100.CU.IDLE;
            this.ruState = E100.RU.IDLE;
            this.bMask = E100.MASK.M;
            this.updateIRQ();
            break;
        case 3:
            if (this.isMaster()) this.setLong(addr + 596, 0xA005);
            break;
        }
    }

    /**
     * mdi()
     *
     * Performs an MDI read (opcode 2) or write (opcode 1) of a PHY register; only PHY address 1 answers.
     *
     * @this {E100}
     */
    mdi()
    {
        let dw = this.dwMDI;
        let reg = (dw >> 16) & 0x1f, phy = (dw >> 21) & 0x1f, op = (dw >> 26) & 0x3;
        let data = dw & 0xffff;
        if (op == 2) {
            data = (phy == 1 && reg < this.awPHY.length)? this.awPHY[reg] : (phy == 1? 0 : 0xffff);
        } else if (op == 1 && phy == 1 && reg < this.awPHY.length) {
            if (reg == 0) this.awPHY[0] = data & ~0x8200;       // (reset and restart autonegotiation complete at once)
        }
        this.dwMDI = ((dw & 0x2FFF0000) | 0x10000000 | data) >>> 0;
        if (dw & 0x20000000) {
            this.bStat |= E100.STAT.MDI;
            this.updateIRQ();
        }
    }

    /**
     * writeEEPROM(b)
     *
     * Clocks the serial EEPROM: while EECS is set, each rising edge of EESK shifts in EEDI; after a start bit,
     * a 2-bit opcode and a 6-bit address, a read (10b) drives a dummy zero on EEDO and then the word's 16 bits
     * (MSB first, one per rising edge), continuing with the next word; a write (01b) shifts in 16 bits and
     * stores them if writes are enabled (by EWEN, 00b with an address of 11xxxxb, until EWDS, 00b with 00xxxxb).
     * EEDO is high otherwise, so a driver can find the address length by watching for the dummy zero.
     *
     * @this {E100}
     * @param {number} b
     */
    writeEEPROM(b)
    {
        let prev = this.bEECtrl;
        this.bEECtrl = b & (E100.EE.SK | E100.EE.CS | E100.EE.DI);
        if (!(b & E100.EE.CS)) {
            this.eeState = 0;
            this.fEEDO = true;
            return;
        }
        if (!(b & E100.EE.SK) || (prev & E100.EE.SK)) return;
        let bit = (b & E100.EE.DI)? 1 : 0;
        switch(this.eeState) {
        case 0:                                 // waiting for the start bit
            if (bit) {
                this.eeState = 1;
                this.eeBits = 0;
                this.eeCount = 0;
            }
            break;
        case 1:                                 // opcode and address
            this.eeBits = (this.eeBits << 1) | bit;
            if (++this.eeCount == 2 + E100.EE_ADDR_BITS) {
                let op = this.eeBits >> E100.EE_ADDR_BITS;
                this.eeAddr = this.eeBits & (E100.EE_WORDS - 1);
                this.eeCount = 0;
                this.eeData = 0;
                if (op == 2) {
                    this.eeState = 2;
                    this.fEEDO = false;         // the dummy zero
                } else if (op == 1) {
                    this.eeState = 3;
                } else {
                    if (op == 0) {
                        let sub = this.eeAddr >> (E100.EE_ADDR_BITS - 2);
                        if (sub == 3) this.fEEWrite = true;
                        if (sub == 0) this.fEEWrite = false;
                    }
                    this.eeState = 4;
                }
            }
            break;
        case 2:                                 // reading
            this.fEEDO = !!((this.awEEPROM[this.eeAddr] >> (15 - this.eeCount)) & 1);
            if (++this.eeCount == 16) {
                this.eeCount = 0;
                this.eeAddr = (this.eeAddr + 1) & (E100.EE_WORDS - 1);
            }
            break;
        case 3:                                 // writing
            this.eeData = (this.eeData << 1) | bit;
            if (++this.eeCount == 16) {
                if (this.fEEWrite) this.awEEPROM[this.eeAddr] = this.eeData & 0xffff;
                this.eeState = 4;
            }
            break;
        }
    }

    /**
     * command(b)
     *
     * Performs the CU command (bits 4-7) and the RU command (bits 0-2) in an SCB command byte.
     *
     * @this {E100}
     * @param {number} b
     */
    command(b)
    {
        let ptr = this.dwPointer;
        switch(b >> 4) {
        case 0x1:                               // CU start
            this.cbNext = (this.cuBase + ptr) >>> 0;
            this.runCU();
            break;
        case 0x2:                               // CU resume
        case 0xA:                               // CU static resume (82558)
            if (this.cuState == E100.CU.SUSPENDED) this.runCU();
            break;
        case 0x4:                               // load dump counters address
            this.dumpAddr = (this.cuBase + ptr) >>> 0;
            break;
        case 0x5:                               // dump statistical counters
        case 0x7:                               // dump and reset statistical counters
            if (this.isMaster()) {
                for (let i = 0; i < E100.DUMP_SIZE; i++) this.setLong(this.dumpAddr + i * 4, this.aCounters[i]);
                this.setLong(this.dumpAddr + E100.DUMP_SIZE * 4, (b >> 4) == 0x5? 0xA005 : 0xA007);
                if ((b >> 4) == 0x7) this.aCounters.fill(0);
            }
            break;
        case 0x6:                               // load CU base
            this.cuBase = ptr;
            break;
        }
        switch(b & 0x7) {
        case 0x1:                               // RU start
            this.rfdNext = (this.ruBase + ptr) >>> 0;
            this.ruState = E100.RU.READY;
            break;
        case 0x2:                               // RU resume
            if (this.ruState == E100.RU.SUSPENDED) this.ruState = E100.RU.READY;
            break;
        case 0x4:                               // RU abort
            if (this.ruState == E100.RU.READY) this.bStat |= E100.STAT.RNR;
            this.ruState = E100.RU.IDLE;
            break;
        case 0x6:                               // load RU base
            this.ruBase = ptr;
            break;
        }
        this.updateIRQ();
    }

    /**
     * runCU()
     *
     * Executes CBs from cbNext until one ends the list (EL) or suspends the CU (S).  A list that does neither
     * after 1024 CBs (eg, a ring with no end) is stopped there, with the CU suspended, as if the last one had
     * set S.
     *
     * @this {E100}
     */
    runCU()
    {
        if (!this.isMaster()) {
            this.cuState = E100.CU.IDLE;
            return;
        }
        this.cuState = E100.CU.ACTIVE;
        for (let n = 0; n < 1024; n++) {
            let cb = this.cbNext;
            let wCmd = this.getShort(cb + 2);
            let wStatus = E100.CB.OK;
            switch(wCmd & E100.CB.CMD) {
            case 1:                             // IA setup
                for (let i = 0; i < 6; i++) this.abIA[i] = this.bus.getByte(cb + 8 + i);
                break;
            case 2:                             // configure
                let count = this.bus.getByte(cb + 8) & 0x3f;
                if (count < 8) count = 8;
                if (count > 22) count = 22;
                for (let i = 0; i < count; i++) this.abConfig[i] = this.bus.getByte(cb + 8 + i);
                break;
            case 3:                             // multicast setup
                let len = this.getShort(cb + 8) & 0x3fff;
                this.aMulticast = [];
                for (let i = 0; i + 6 <= len; i += 6) {
                    let addr = [];
                    for (let j = 0; j < 6; j++) addr.push(this.bus.getByte(cb + 10 + i + j));
                    this.aMulticast.push(addr);
                }
                break;
            case 4:                             // transmit
                this.transmit(cb, wCmd);
                break;
            case 6:                             // dump
                this.setLong(this.getLong(cb + 8) + 596, 0xA005);
                break;
            }
            this.setShort(cb, E100.CB.C | wStatus);
            if (wCmd & E100.CB.I) this.bStat |= E100.STAT.CX;
            this.cbNext = (this.cuBase + this.getLong(cb + 4)) >>> 0;
            if (wCmd & E100.CB.EL) {
                this.cuState = E100.CU.IDLE;
                this.bStat |= E100.STAT.CNA;
                break;
            }
            if ((wCmd & E100.CB.S) || n == 1023) {
                this.cuState = E100.CU.SUSPENDED;
                this.bStat |= E100.STAT.CNA;
                break;
            }
        }
        this.updateIRQ();
    }

    /**
     * transmit(cb, wCmd)
     *
     * Sends a transmit command's frame: in simplified mode, the TCB byte count's bytes after the TCB; in flexible
     * mode (SF), those bytes and then each buffer in the TBD array (physical addresses, not offsets).
     *
     * @this {E100}
     * @param {number} cb
     * @param {number} wCmd
     */
    transmit(cb, wCmd)
    {
        let frame = [];
        let tbd = this.getLong(cb + 8);
        let count = this.getShort(cb + 12) & 0x3fff;
        for (let i = 0; i < count; i++) frame.push(this.bus.getByte(cb + 16 + i));
        if ((wCmd & E100.CB.SF) && tbd != 0xFFFFFFFF) {
            let nTBD = this.bus.getByte(cb + 15);
            for (let t = 0; t < nTBD; t++) {
                let addr = this.getLong(tbd + t * 8);
                let size = this.getLong(tbd + t * 8 + 4) & 0x3fff;
                for (let i = 0; i < size; i++) frame.push(this.bus.getByte(addr + i));
            }
        }
        if (frame.length > E100.FRAME_MAX) frame.length = E100.FRAME_MAX;
        if ((this.abConfig[18] & 0x02) && frame.length < E100.FRAME_MIN) {
            while (frame.length < E100.FRAME_MIN) frame.push(0);
        }
        this.aCounters[0]++;                    // transmit good frames
        if (this.sendFrame) {
            this.sendFrame.call(this.connection, frame);
            this.cpu.yieldIO();     // (so that the answer can arrive soon)
        }
    }

    /**
     * receiveFrame(frame)
     *
     * Stores a frame from the network in the next RFD (padding it to the minimum length), unless the RU isn't
     * ready (in which case, if the frame is for us, it counts a resource error) or the frame isn't for us.
     *
     * @this {E100}
     * @param {Array.<number>|Uint8Array} frame
     * @returns {boolean} true if stored, false if not
     */
    receiveFrame(frame)
    {
        if (!this.pciDev || frame.length < 6 || frame.length > E100.FRAME_MAX) return false;
        let fBroadcast = frame[0] == 0xff && frame[1] == 0xff && frame[2] == 0xff && frame[3] == 0xff && frame[4] == 0xff && frame[5] == 0xff;
        let fMulticast = !fBroadcast && (frame[0] & 0x01);
        if (!(this.abConfig[15] & 0x01)) {
            if (fBroadcast) {
                if (this.abConfig[15] & 0x02) return false;
            } else if (fMulticast) {
                if (!(this.abConfig[21] & 0x08) && !this.aMulticast.some((addr) => addr.every((b, i) => b == frame[i]))) return false;
            } else {
                for (let i = 0; i < 6; i++) {
                    if (frame[i] != this.abIA[i]) return false;
                }
            }
        }
        if (this.ruState != E100.RU.READY || !this.isMaster()) {
            this.aCounters[E100.DUMP_RXRES]++;
            return false;
        }
        let rfd = this.rfdNext;
        let wCmd = this.getShort(rfd + 2);
        let size = this.getShort(rfd + 14) & 0x3fff;
        let len = Math.max(frame.length, E100.FRAME_MIN);
        let wStatus = E100.CB.C | E100.CB.OK;
        if (len > size) {
            len = size;
            wStatus = E100.CB.C;                // (a frame that doesn't fit isn't OK)
        }
        for (let i = 0; i < len; i++) this.bus.setByte(rfd + 16 + i, i < frame.length? frame[i] : 0);
        this.setShort(rfd + 12, len | 0xC000);   // EOF, F, and the actual count
        this.setShort(rfd, wStatus);
        this.aCounters[9]++;                    // receive good frames
        this.bStat |= E100.STAT.FR;
        this.rfdNext = (this.ruBase + this.getLong(rfd + 4)) >>> 0;
        if (wCmd & E100.CB.EL) {
            this.ruState = E100.RU.NORES;
            this.bStat |= E100.STAT.RNR;
        } else if (wCmd & E100.CB.S) {
            this.ruState = E100.RU.SUSPENDED;
            this.bStat |= E100.STAT.RNR;
        }
        this.updateIRQ();
        return true;
    }

    /**
     * isMaster()
     *
     * @this {E100}
     * @returns {boolean} true if the PC has enabled bus mastering (without it, the 82557 can't reach memory)
     */
    isMaster()
    {
        return !!(this.pciDev['config'][0x04] & PCI.CMD.MASTER);
    }

    /**
     * getShort(addr)
     *
     * @this {E100}
     * @param {number} addr (physical)
     * @returns {number}
     */
    getShort(addr)
    {
        return this.bus.getByte(addr) | (this.bus.getByte(addr + 1) << 8);
    }

    /**
     * getLong(addr)
     *
     * @this {E100}
     * @param {number} addr (physical)
     * @returns {number}
     */
    getLong(addr)
    {
        return (this.getShort(addr) | (this.getShort(addr + 2) << 16)) >>> 0;
    }

    /**
     * setShort(addr, w)
     *
     * @this {E100}
     * @param {number} addr (physical)
     * @param {number} w
     */
    setShort(addr, w)
    {
        this.bus.setByte(addr, w & 0xff);
        this.bus.setByte(addr + 1, (w >> 8) & 0xff);
    }

    /**
     * setLong(addr, dw)
     *
     * @this {E100}
     * @param {number} addr (physical)
     * @param {number} dw
     */
    setLong(addr, dw)
    {
        this.setShort(addr, dw & 0xffff);
        this.setShort(addr + 2, (dw >>> 16) & 0xffff);
    }

    /**
     * updateIRQ()
     *
     * The 82557 requests an interrupt while any STAT/ACK bit is set and M isn't (82558 drivers can also mask
     * the CX, FR, CNA, and RNR causes, with the mask byte's bits 4-7, which match their STAT/ACK bits).  Like NE2000, it changes the IRQ line only when its own request
     * changes.
     *
     * @this {E100}
     */
    updateIRQ()
    {
        let fIRQ = !(this.bMask & E100.MASK.M) && !!(this.bStat & ~(this.bMask & 0xF0));
        if (!this.chipset || fIRQ == this.fIRQ) return;
        this.fIRQ = fIRQ;
        if (fIRQ) {
            this.chipset.setIRR(this.nIRQ);
        } else {
            this.chipset.clearIRR(this.nIRQ);
        }
    }

    /**
     * E100.init()
     *
     * This function operates on every HTML element of class "e100", extracting the JSON-encoded parameters
     * for the E100 constructor from the element's "data-value" attribute, invoking the constructor to create
     * an E100 component, and then binding any associated HTML controls to the new component.
     */
    static init()
    {
        let aeNIC = Component.getElementsByClass(APPCLASS, "e100");
        for (let iNIC = 0; iNIC < aeNIC.length; iNIC++) {
            let eNIC = aeNIC[iNIC];
            let parms = Component.getComponentParms(eNIC);
            let nic = new E100(parms);
            Component.bindComponentControls(nic, eNIC, APPCLASS);
        }
    }
}

/**
 * Initialize every E100 module on the page.
 */
WebLib.onInit(E100.init);
