/**
 * @fileoverview Implements a Hayes-compatible modem for the PCx86 SerialPort component
 * @author Jeff Parsons <Jeff@pcjs.org>
 * @copyright © 2012-2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * This file is part of PCjs, a computer emulation software project at <https://www.pcjs.org>.
 */

/**
 * A Modem sits between a SerialPort and the "phone numbers" that other code adds to it (see addNumber()), and
 * understands enough of the Hayes Smartmodem command set for programs that dial a number, exchange data, escape
 * to command mode, and hang up:
 *
 *      A/          repeat the last command line (no AT or CR)
 *      ATA         answer (there are never incoming calls, so the result is NO CARRIER)
 *      ATD...      dial (T, P, W, ",", "-", "(", ")", "@", and "!" are ignored; L redials the last number,
 *                  and a trailing ";" returns to command mode after dialing); a dial string with a "." or ":"
 *                  (eg, ATDTbbs.example.com:2023) is a host instead (see addHost())
 *      ATE0/1      echo commands off/on
 *      ATH         hang up
 *      ATI0-9      identify (ATI0 and ATI3 return text; the rest just OK)
 *      ATO         return online (after an escape)
 *      ATQ0/1      results on/off
 *      ATSn=v      set register n (S2 is the escape character, S3 CR, S4 LF, S5 BACKSPACE, S12 the guard time
 *      ATSn?       in 1/50 seconds); ATSn? displays it
 *      ATV0/1      numeric/verbose results
 *      ATX0-4      result set (X0 reports BUSY, NO DIALTONE, and NO ANSWER as NO CARRIER, and CONNECT
 *                  without a speed)
 *      ATZ, AT&F   reset (and hang up)
 *
 * and accepts (and ignores) the other common settings (B, C, L, M, N, P, T, Y, and &, \, or % followed by a
 * letter and any digits).  Anything else is an ERROR.  Online, the escape sequence is 3 escape characters
 * (S2) preceded and followed by at least the guard time (S12) without data; the escape characters are still
 * sent, as on a real modem.  Dropping DTR hangs up (like AT&D2).
 *
 * A number is any string of digits (others are ignored, so "555-0100" and "5550100" are the same number), and
 * its service is an object with these functions (named with strings, since they're called from outside):
 *
 *      'connect'(send, hangup)     the number answered: send(data) sends data (an Array of bytes) to the
 *                                  serial port, and hangup() ends the call from the service's end
 *      'receive'(data)             data (an Array of bytes) from the serial port
 *      'disconnect'()              the call ended (the modem hung up)
 *
 * A host is a name or address and an optional port (23 by default, for Telnet), which the service that addHost()
 * gives the modem connects to, as today's "WiFi modems" for vintage computers do: its 'connect' function gets a
 * third argument, the host and port (eg, "bbs.example.com:23"), and returns a Promise that resolves once the
 * connection is open (CONNECT) or rejects if it can't be (NO ANSWER).  Like those modems, the modem speaks Telnet
 * on the connection: it answers the other end's option requests (letting it echo and suppress go-aheads, and
 * refusing everything else), removes Telnet commands (and the NUL after a CR) from the data it receives, and
 * sends a CR as CR NUL and a 0FFh byte as two.
 *
 * The SerialPort is the modem's own host, which provides receiveData(data), setCarrier(fOn), getBaud(), and CPU
 * timers (addTimer and setTimer), so all the modem's times are machine times.
 *
 * @class Modem
 * @unrestricted
 */
export default class Modem {

    static STATE = {
        COMMAND:    0,              // no call: command mode
        DIALING:    1,              // waiting for the number to answer
        ONLINE:     2,              // data mode
        ESCAPED:    3               // command mode during a call (after the escape sequence)
    };

    static RESULT = {
        OK:         0,
        CONNECT:    1,
        RING:       2,
        NO_CARRIER: 3,
        ERROR:      4,
        NO_DIALTONE:6,
        BUSY:       7,
        NO_ANSWER:  8
    };

    static TEXT = ["OK", "CONNECT", "RING", "NO CARRIER", "ERROR", "CONNECT 1200", "NO DIALTONE", "BUSY", "NO ANSWER"];

    static REGS = [0, 0, 43, 13, 10, 8, 2, 50, 2, 6, 14, 95, 50];

    static DIAL_TIME = 1000;        // milliseconds of "ringing" before a number answers (or doesn't)
    static LINE_MAX = 80;           // maximum command line length (after AT), long enough for most host names

    static TELNET = {
        IAC:        255,
        DONT:       254,
        DO:         253,
        WONT:       252,
        WILL:       251,
        SB:         250,
        SE:         240,
        ECHO:       1,
        SGA:        3               // suppress go-ahead
    };

    /**
     * constructor(host)
     *
     * @this {Modem}
     * @param {Object} host
     */
    constructor(host)
    {
        this.host = host;
        this.numbers = {};
        this.hostService = null;
        this.dialHost = "";
        this.fTelnet = false;
        this.tnState = 0;
        this.tnCmd = 0;
        this.tnCR = false;
        this.tnReplies = {};
        this.state = Modem.STATE.COMMAND;
        this.service = null;
        this.line = "";
        this.lastLine = "";
        this.lastNumber = "";
        this.dialNumber = "";
        this.fDialOnly = false;
        this.fDTR = false;
        this.nPlus = 0;
        this.fQuiet = false;
        this.timerDial = this.timerGuard = -1;
        this.reset();
    }

    /**
     * reset()
     *
     * @this {Modem}
     */
    reset()
    {
        this.fEcho = true;
        this.fResults = true;
        this.fVerbose = true;
        this.nX = 4;
        this.regs = Modem.REGS.slice();
    }

    /**
     * addNumber(number, service)
     *
     * @this {Modem}
     * @param {string} number
     * @param {Object} service
     * @returns {boolean} true if added, false if the number is invalid or already taken
     */
    addNumber(number, service)
    {
        let digits = Modem.getDigits(number);
        if (!digits || this.numbers[digits]) return false;
        this.numbers[digits] = service;
        return true;
    }

    /**
     * addHost(service)
     *
     * Sets the service that connects to hosts (see Modem).
     *
     * @this {Modem}
     * @param {Object} service
     */
    addHost(service)
    {
        this.hostService = service;
    }

    /**
     * getHost(s)
     *
     * Returns the host and port in a dial string (after D), or "" if it's a number (no "." or ":").
     *
     * @param {string} s (in upper case, without spaces)
     * @returns {string} (eg, "bbs.example.com:23")
     */
    static getHost(s)
    {
        let host = s.replace(/^[TP]/, "").replace(/"/g, "").toLowerCase();
        let match = host.match(/^([a-z0-9][a-z0-9.-]*)(:([0-9]{1,5}))?$/);
        if (!match || host.indexOf(".") < 0 && !match[2]) return "";
        let port = match[3]? +match[3] : 23;
        return port && port < 65536? match[1] + ":" + port : "";
    }

    /**
     * getDigits(s)
     *
     * @param {string} s
     * @returns {string}
     */
    static getDigits(s)
    {
        return s.replace(/[^0-9*#]/g, "");
    }

    /**
     * receiveByte(b)
     *
     * Receives a byte that the serial port transmitted.
     *
     * @this {Modem}
     * @param {number} b
     * @returns {boolean}
     */
    receiveByte(b)
    {
        switch(this.state) {
        case Modem.STATE.ONLINE:
            this.checkEscape(b);
            if (this.service) {
                let T = Modem.TELNET;
                this.service['receive'](!this.fTelnet? [b] : (b == T.IAC? [b, b] : (b == 13? [b, 0] : [b])));
            }
            break;
        case Modem.STATE.DIALING:
            /**
             * Like a real modem, any character aborts a dial in progress.
             */
            this.hangup();
            this.sendResult(Modem.RESULT.NO_CARRIER);
            break;
        default:
            this.receiveCommand(b);
            break;
        }
        return true;
    }

    /**
     * receiveCommand(b)
     *
     * @this {Modem}
     * @param {number} b
     */
    receiveCommand(b)
    {
        if (this.fEcho) this.host.receiveData([b]);
        let c = b & 0x7F;
        let ch = String.fromCharCode(c).toUpperCase();
        if (this.line.length < 2) {
            if (this.line == "A" && ch == "/") {
                this.line = "";
                this.execute(this.lastLine);
            } else if (this.line == "A" && ch == "T") {
                this.line += ch;
            } else {
                this.line = (ch == "A"? ch : "");
            }
            return;
        }
        if (c == this.regs[3]) {
            let line = this.line.slice(2);
            this.line = "";
            this.lastLine = line;
            this.execute(line);
        }
        else if (c == this.regs[5]) {
            if (this.line.length > 2) this.line = this.line.slice(0, -1);
        }
        else if (c >= 0x20 && this.line.length < Modem.LINE_MAX + 2) {
            this.line += ch;
        }
    }

    /**
     * execute(line)
     *
     * @this {Modem}
     * @param {string} line (the command line after AT, in upper case)
     */
    execute(line)
    {
        let s = line.replace(/ /g, "");
        let i = 0;
        let getNum = function() {
            let digits = s.slice(i).match(/^[0-9]*/)[0];
            i += digits.length;
            return digits? +digits : 0;
        };
        let result = Modem.RESULT.OK, info = [];
        while (i < s.length && result == Modem.RESULT.OK) {
            let c = s[i++], n;
            switch(c) {
            case 'A':
                this.hangup();
                result = Modem.RESULT.NO_CARRIER;
                break;
            case 'D':
                this.sendInfo(info);
                this.dial(s.slice(i));
                return;
            case 'E':
                this.fEcho = !!getNum();
                break;
            case 'H':
                getNum();
                this.hangup();
                break;
            case 'I':
                n = getNum();
                if (n == 0) info.push("PCjs Hayes-compatible modem");
                if (n == 3) info.push("Phone book: " + (Object.keys(this.numbers).join(", ") || "empty"));
                break;
            case 'O':
                getNum();
                if (!this.service) {
                    result = Modem.RESULT.NO_CARRIER;
                    break;
                }
                this.sendInfo(info);
                this.goOnline();
                return;
            case 'Q':
                this.fResults = !getNum();
                break;
            case 'S':
                n = getNum();
                if (s[i] == '=') {
                    i++;
                    let v = getNum();
                    if (n < this.regs.length) this.regs[n] = v & 0xff;
                } else if (s[i] == '?') {
                    i++;
                    info.push(("00" + (n < this.regs.length? this.regs[n] : 0)).slice(-3));
                } else {
                    result = Modem.RESULT.ERROR;
                }
                break;
            case 'V':
                this.fVerbose = !!getNum();
                break;
            case 'X':
                n = getNum();
                if (n > 4) {
                    result = Modem.RESULT.ERROR;
                } else {
                    this.nX = n;
                }
                break;
            case 'Z':
                getNum();
                this.hangup();
                this.reset();
                break;
            case 'B': case 'C': case 'L': case 'M': case 'N': case 'P': case 'T': case 'Y':
                getNum();
                break;
            case '&': case '\\': case '%':
                c = s[i++] || "";
                if (c < 'A' || c > 'Z') {
                    result = Modem.RESULT.ERROR;
                    break;
                }
                getNum();
                if (c == 'F') {
                    this.hangup();
                    this.reset();
                }
                break;
            default:
                result = Modem.RESULT.ERROR;
                break;
            }
        }
        this.sendInfo(info);
        this.sendResult(result);
    }

    /**
     * dial(s)
     *
     * @this {Modem}
     * @param {string} s (the dial string, after D)
     */
    dial(s)
    {
        if (this.service) {
            this.sendResult(Modem.RESULT.ERROR);
            return;
        }
        let host = (s[0] == 'L'? "" : Modem.getHost(s));
        let number = (s[0] == 'L'? this.lastNumber : (host || Modem.getDigits(s)));
        if (number) this.lastNumber = number;
        this.dialNumber = number;
        this.dialHost = (number.indexOf(":") > 0? number : "");
        this.fDialOnly = (s.slice(-1) == ';');
        this.state = Modem.STATE.DIALING;
        if (this.dialHost && !this.fDialOnly) {
            this.connectHost();
            return;
        }
        if (this.timerDial < 0) {
            let modem = this;
            this.timerDial = this.host.addTimer("modem.dial", function dialTimer() {
                modem.answer();
            });
        }
        this.host.setTimer(this.timerDial, Modem.DIAL_TIME, true);
    }

    /**
     * answer()
     *
     * Called when the number being dialed answers (or doesn't).
     *
     * @this {Modem}
     */
    answer()
    {
        if (this.state != Modem.STATE.DIALING) return;
        if (this.fDialOnly) {
            this.state = Modem.STATE.COMMAND;
            this.sendResult(Modem.RESULT.OK);
            return;
        }
        let service = this.numbers[this.dialNumber];
        if (!service) {
            this.state = Modem.STATE.COMMAND;
            this.sendResult(this.dialNumber? Modem.RESULT.NO_ANSWER : Modem.RESULT.NO_CARRIER);
            return;
        }
        this.service = service;
        this.host.setCarrier(true);
        this.goOnline();
        let modem = this;
        service['connect'](function send(data) {
            if (modem.service === service && modem.state == Modem.STATE.ONLINE) modem.host.receiveData(data);
        }, function hangup() {
            if (modem.service === service) {
                modem.hangup();
                modem.sendResult(Modem.RESULT.NO_CARRIER);
            }
        });
    }

    /**
     * connectHost()
     *
     * Asks the host service (if any) to connect to dialHost, and goes online (with Telnet) once it has.
     *
     * @this {Modem}
     */
    connectHost()
    {
        let service = this.hostService;
        if (!service) {
            this.state = Modem.STATE.COMMAND;
            this.sendResult(Modem.RESULT.NO_CARRIER);
            return;
        }
        this.service = service;
        this.fTelnet = true;
        this.tnState = 0;
        this.tnReplies = {};
        let modem = this;
        let send = function(data) {
            if (modem.service === service && modem.state == Modem.STATE.ONLINE) {
                data = modem.telnetIn(data);
                if (data.length) modem.host.receiveData(data);
            }
        };
        let hangup = function() {
            if (modem.service === service) {
                modem.hangup();
                modem.sendResult(Modem.RESULT.NO_CARRIER);
            }
        };
        Promise.resolve(service['connect'](send, hangup, this.dialHost)).then(function() {
            if (modem.service !== service || modem.state != Modem.STATE.DIALING) return;
            modem.host.setCarrier(true);
            modem.goOnline();
        }, function() {
            if (modem.service !== service || modem.state != Modem.STATE.DIALING) return;
            modem.service = null;
            modem.state = Modem.STATE.COMMAND;
            modem.sendResult(Modem.RESULT.NO_ANSWER);
        });
    }

    /**
     * telnetIn(data)
     *
     * Removes the Telnet commands from data received from a host, answering its option requests.
     *
     * @this {Modem}
     * @param {!Array.<number>} data
     * @returns {Array.<number>}
     */
    telnetIn(data)
    {
        let T = Modem.TELNET, out = [];
        for (let b of data) {
            switch(this.tnState) {
            case 0:                     // data (and a NUL after a CR is dropped)
                if (b == T.IAC) {
                    this.tnState = 1;
                } else if (b || !this.tnCR) {
                    out.push(b);
                }
                this.tnCR = (b == 13);
                break;
            case 1:                     // after IAC
                this.tnState = 0;
                if (b == T.IAC) {
                    out.push(b);
                } else if (b >= T.WILL && b <= T.DONT) {
                    this.tnCmd = b;
                    this.tnState = 2;
                } else if (b == T.SB) {
                    this.tnState = 3;
                }
                break;
            case 2:                     // after IAC and WILL, WONT, DO, or DONT
                this.tnState = 0;
                this.telnetOption(this.tnCmd, b);
                break;
            case 3:                     // in a subnegotiation, which ends with IAC SE
                if (b == T.IAC) this.tnState = 4;
                break;
            case 4:
                this.tnState = (b == T.SE? 0 : 3);
                break;
            }
        }
        return out;
    }

    /**
     * telnetOption(cmd, option)
     *
     * Answers a WILL with DO (for ECHO and SGA) or DONT, and a DO with WILL (for SGA) or WONT, but answers the
     * same request again only if its answer changed, so that no request goes back and forth forever.
     *
     * @this {Modem}
     * @param {number} cmd
     * @param {number} option
     */
    telnetOption(cmd, option)
    {
        let T = Modem.TELNET, reply;
        if (cmd == T.WILL) {
            reply = (option == T.ECHO || option == T.SGA)? T.DO : T.DONT;
        } else if (cmd == T.DO) {
            reply = (option == T.SGA)? T.WILL : T.WONT;
        } else {
            return;
        }
        let key = cmd + "." + option;
        if (this.tnReplies[key] == reply) return;
        this.tnReplies[key] = reply;
        if (this.service) this.service['receive']([T.IAC, reply, option]);
    }

    /**
     * goOnline()
     *
     * @this {Modem}
     */
    goOnline()
    {
        this.state = Modem.STATE.ONLINE;
        this.sendResult(Modem.RESULT.CONNECT);
        this.nPlus = 0;
        this.fQuiet = false;
        this.armGuard();
    }

    /**
     * hangup()
     *
     * @this {Modem}
     */
    hangup()
    {
        let service = this.service;
        this.service = null;
        this.fTelnet = false;
        this.state = Modem.STATE.COMMAND;
        if (service) {
            this.host.setCarrier(false);
            service['disconnect']();
        }
    }

    /**
     * armGuard()
     *
     * @this {Modem}
     */
    armGuard()
    {
        if (this.timerGuard < 0) {
            let modem = this;
            this.timerGuard = this.host.addTimer("modem.guard", function guardTimer() {
                modem.guardTime();
            });
        }
        this.host.setTimer(this.timerGuard, Math.max(this.regs[12], 1) * 20, true);
    }

    /**
     * checkEscape(b)
     *
     * Counts escape characters that follow a guard time without data.
     *
     * @this {Modem}
     * @param {number} b
     */
    checkEscape(b)
    {
        if (b == this.regs[2] && this.nPlus < 3 && (this.nPlus || this.fQuiet)) {
            this.nPlus++;
        } else {
            this.nPlus = 0;
        }
        this.fQuiet = false;
        this.armGuard();
    }

    /**
     * guardTime()
     *
     * Called when a guard time has passed without data; after 3 escape characters, that's an escape.
     *
     * @this {Modem}
     */
    guardTime()
    {
        this.fQuiet = true;
        if (this.nPlus == 3 && this.state == Modem.STATE.ONLINE) {
            this.nPlus = 0;
            this.state = Modem.STATE.ESCAPED;
            this.sendResult(Modem.RESULT.OK);
        }
    }

    /**
     * updateDTR(fDTR)
     *
     * @this {Modem}
     * @param {boolean} fDTR
     */
    updateDTR(fDTR)
    {
        if (this.fDTR && !fDTR && this.state != Modem.STATE.COMMAND) {
            this.hangup();
        }
        this.fDTR = fDTR;
    }

    /**
     * sendInfo(info)
     *
     * @this {Modem}
     * @param {!Array.<string>} info
     */
    sendInfo(info)
    {
        let crlf = String.fromCharCode(this.regs[3], this.regs[4]);
        for (let s of info) this.sendText(crlf + s);
        if (info.length) this.sendText(crlf);
    }

    /**
     * sendResult(result)
     *
     * @this {Modem}
     * @param {number} result
     */
    sendResult(result)
    {
        if (!this.fResults) return;
        if (this.nX == 0 && result > Modem.RESULT.ERROR) {
            result = Modem.RESULT.NO_CARRIER;
        }
        let text = Modem.TEXT[result];
        if (result == Modem.RESULT.CONNECT && this.nX) {
            let baud = this.host.getBaud();
            if (baud == 1200) {
                result = 5;
            } else if (baud == 2400) {
                result = 10;
            }
            if (baud > 300) text += " " + baud;
        }
        if (this.fVerbose) {
            let crlf = String.fromCharCode(this.regs[3], this.regs[4]);
            this.sendText(crlf + text + crlf);
        } else {
            this.sendText(result + String.fromCharCode(this.regs[3]));
        }
    }

    /**
     * sendText(s)
     *
     * @this {Modem}
     * @param {string} s
     */
    sendText(s)
    {
        this.host.receiveData(Array.from(s, (ch) => ch.charCodeAt(0)));
    }
}
