/**
 * @fileoverview Animated GIF support
 * @author Jeff Parsons <Jeff@pcjs.org>
 * @copyright © 2012-2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * This file is part of PCjs, a computer emulation software project at <https://www.pcjs.org>.
 */

/**
 * This class records samples of a screen (eg, one for every animation frame) and encodes them as a GIF
 * that replicates what the screen displayed, including anything that blinks (eg, a cursor, or characters
 * with the blink attribute).
 *
 * Each distinct image is stored once, as palette indexes, along with the times that it appeared.  If the
 * images repeat in a cycle (as blinking does), the GIF contains one cycle, with each image's delay averaged
 * over all the cycles, so that it loops without a seam; otherwise, it contains everything that was sampled.
 *
 * @class GIFLib
 * @property {number} cx
 * @property {number} cy
 * @property {Array.<number>} aColors (palette of 0xBBGGRR values)
 * @property {Map} mapColors (maps masked colors to palette indexes)
 * @property {number} maskColor (clears the low bits of each color byte when there are too many colors)
 * @property {Array.<Uint8Array>} aImages (distinct images, as palette indexes)
 * @property {Map} mapImages (maps image hashes to image indexes)
 * @property {Array.<Array.<number>>} aRuns (image index and time for each change of image)
 * @property {number} msEnd (time of the last sample)
 */
export default class GIFLib {
    /**
     * GIFLib(cx, cy)
     *
     * @this {GIFLib}
     * @param {number} cx (width of every sample, in pixels)
     * @param {number} cy (height of every sample, in pixels)
     */
    constructor(cx, cy)
    {
        this.cx = cx;
        this.cy = cy;
        this.aColors = [];
        this.mapColors = new Map();
        this.maskColor = 0xffffff;
        this.aImages = [];
        this.mapImages = new Map();
        this.aRuns = [];
        this.msEnd = 0;
    }

    /**
     * addSample(pixels, ms)
     *
     * @this {GIFLib}
     * @param {Uint32Array} pixels (RGBA pixels in memory order, as returned by getImageData(); alpha is ignored)
     * @param {number} ms (time of the sample, in milliseconds)
     * @returns {boolean} (true if the image differs from the previous sample's)
     */
    addSample(pixels, ms)
    {
        /**
         * Two hashes of the pixels identify the image, so that only a new image has to be converted and stored.
         */
        let h1 = 0x811c9dc5;
        let h2 = 0;
        for (let i = 0, n = pixels.length; i < n; i++) {
            let p = pixels[i];
            h1 = Math.imul(h1 ^ p, 0x01000193);
            h2 = (Math.imul(h2, 31) + p) | 0;
        }
        let key = h1 + "," + h2;
        let iImage = this.mapImages.get(key);
        if (iImage === undefined) {
            iImage = this.aImages.length;
            this.aImages.push(this.getIndexes(pixels));
            this.mapImages.set(key, iImage);
        }
        this.msEnd = ms;
        let nRuns = this.aRuns.length;
        if (!nRuns || this.aRuns[nRuns - 1][0] != iImage) {
            this.aRuns.push([iImage, ms]);
            return true;
        }
        return false;
    }

    /**
     * getIndexes(pixels)
     *
     * @this {GIFLib}
     * @param {Uint32Array} pixels
     * @returns {Uint8Array} (the palette index of each pixel)
     */
    getIndexes(pixels)
    {
        let n = pixels.length;
        let indexes = new Uint8Array(n);
        let i = 0, pixelPrev = -1, index = 0;
        while (i < n) {
            let pixel = pixels[i] & 0xffffff;
            if (pixel !== pixelPrev) {
                let color = pixel & this.maskColor;
                index = this.mapColors.get(color);
                if (index === undefined) {
                    if (this.aColors.length == 256) {
                        /**
                         * The palette is full, so merge similar colors, and then convert the image again.
                         */
                        this.reduceColors();
                        i = 0;
                        pixelPrev = -1;
                        continue;
                    }
                    index = this.aColors.length;
                    this.aColors.push(pixel);
                    this.mapColors.set(color, index);
                }
                pixelPrev = pixel;
            }
            indexes[i++] = index;
        }
        return indexes;
    }

    /**
     * reduceColors()
     *
     * Clears another low bit of every color byte, merges the palette entries that are now the same color,
     * and updates the images to match.
     *
     * @this {GIFLib}
     */
    reduceColors()
    {
        this.maskColor = (this.maskColor << 1) & 0xfefefe;
        let aColors = [], mapColors = new Map(), remap = new Uint8Array(256);
        for (let i = 0; i < this.aColors.length; i++) {
            let color = this.aColors[i] & this.maskColor;
            let index = mapColors.get(color);
            if (index === undefined) {
                index = aColors.length;
                aColors.push(this.aColors[i]);
                mapColors.set(color, index);
            }
            remap[i] = index;
        }
        this.aColors = aColors;
        this.mapColors = mapColors;
        for (let indexes of this.aImages) {
            for (let i = 0, n = indexes.length; i < n; i++) {
                indexes[i] = remap[indexes[i]];
            }
        }
    }

    /**
     * getCycle()
     *
     * Looks for the shortest cycle of images that every run fits, and that the complete runs repeat at
     * least twice.  The first and last runs are incomplete: the first image was on the screen before
     * sampling began, and the last one was still there when it ended.
     *
     * @this {GIFLib}
     * @returns {number} (the number of runs in a cycle, or zero if none)
     */
    getCycle()
    {
        let aRuns = this.aRuns, nRuns = aRuns.length;
        for (let nCycle = 2; nCycle * 2 <= nRuns - 2; nCycle++) {
            let i = 0;
            while (i + nCycle < nRuns && aRuns[i][0] == aRuns[i + nCycle][0]) i++;
            if (i + nCycle == nRuns) return nCycle;
        }
        return 0;
    }

    /**
     * getFrames(msFrame)
     *
     * @this {GIFLib}
     * @param {number} msFrame (how long the last sample lasted)
     * @returns {Array.<Array.<number>>} (image index and delay, in hundredths of a second, for each frame)
     */
    getFrames(msFrame)
    {
        let aRuns = this.aRuns, nRuns = aRuns.length;
        let aFrames = [];
        let nCycle = this.getCycle();
        if (nCycle) {
            for (let iRun = 1; iRun <= nCycle; iRun++) {
                let msTotal = 0, nTotal = 0;
                for (let i = iRun; i < nRuns - 1; i += nCycle) {
                    msTotal += aRuns[i + 1][1] - aRuns[i][1];
                    nTotal++;
                }
                aFrames.push([aRuns[iRun][0], msTotal / nTotal]);
            }
        } else {
            for (let i = 0; i < nRuns; i++) {
                aFrames.push([aRuns[i][0], (i + 1 < nRuns? aRuns[i + 1][1] : this.msEnd + msFrame) - aRuns[i][1]]);
            }
        }
        /**
         * GIF delays are in hundredths of a second, so round each one, and carry the error to the next,
         * so that the total stays accurate.  Browsers slow down any delay shorter than GIFLib.MIN_DELAY.
         */
        let error = 0;
        for (let frame of aFrames) {
            let exact = frame[1] / 10 + error;
            frame[1] = Math.max(Math.round(exact), GIFLib.MIN_DELAY);
            error = exact - frame[1];
        }
        return aFrames;
    }

    /**
     * encode(msFrame)
     *
     * @this {GIFLib}
     * @param {number} [msFrame] (how long the last sample lasted; default is 1/60 of a second)
     * @returns {Uint8Array} (the contents of a GIF file)
     */
    encode(msFrame = 1000 / 60)
    {
        let cx = this.cx, cy = this.cy;
        let aFrames = this.getFrames(msFrame);
        let ab = [];
        let addWord = function(w) {
            ab.push(w & 0xff, (w >> 8) & 0xff);
        };
        /**
         * The header, the logical screen descriptor, and the global color table (which must contain a
         * power of two colors).
         */
        let nBits = 1;
        while ((1 << nBits) < this.aColors.length) nBits++;
        ab.push(0x47, 0x49, 0x46, 0x38, 0x39, 0x61);           // "GIF89a"
        addWord(cx);
        addWord(cy);
        ab.push(0x80 | ((nBits - 1) << 4) | (nBits - 1), 0, 0);
        for (let i = 0; i < (1 << nBits); i++) {
            let color = this.aColors[i] || 0;
            ab.push(color & 0xff, (color >> 8) & 0xff, (color >> 16) & 0xff);
        }
        if (aFrames.length > 1) {
            /**
             * The application extension that makes the animation loop forever.
             */
            ab.push(0x21, 0xff, 0x0b);
            ab.push(0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30);     // "NETSCAPE2.0"
            ab.push(0x03, 0x01, 0, 0, 0);
        }
        let indexesPrev = null;
        for (let iFrame = 0; iFrame < aFrames.length; iFrame++) {
            let indexes = this.aImages[aFrames[iFrame][0]];
            /**
             * Every frame after the first contains only the rectangle that differs from the previous frame
             * (the first frame is complete, so nothing is left over when the animation loops).
             */
            let xMin = 0;
            let yMin = 0, xMax = cx - 1, yMax = cy - 1;
            if (indexesPrev) {
                xMin = cx; yMin = cy; xMax = yMax = -1;
                for (let y = 0, i = 0; y < cy; y++) {
                    for (let x = 0; x < cx; x++, i++) {
                        if (indexes[i] != indexesPrev[i]) {
                            if (x < xMin) xMin = x;
                            if (x > xMax) xMax = x;
                            if (y < yMin) yMin = y;
                            yMax = y;
                        }
                    }
                }
                if (xMax < 0) xMin = yMin = xMax = yMax = 0;
            }
            let cxFrame = xMax - xMin + 1, cyFrame = yMax - yMin + 1;
            /**
             * The graphic control extension (which leaves the frame in place, and has its delay), and
             * the image descriptor.
             */
            ab.push(0x21, 0xf9, 0x04, 0x04);
            addWord(aFrames[iFrame][1]);
            ab.push(0, 0, 0x2c);
            addWord(xMin);
            addWord(yMin);
            addWord(cxFrame);
            addWord(cyFrame);
            ab.push(0);
            GIFLib.compress(indexes, cx, xMin, yMin, cxFrame, cyFrame, Math.max(nBits, 2), ab);
            indexesPrev = indexes;
        }
        ab.push(0x3b);
        return new Uint8Array(ab);
    }

    /**
     * compress(indexes, cx, xMin, yMin, cxFrame, cyFrame, nBits, ab)
     *
     * Appends the LZW-compressed pixels of a rectangle, as a series of data blocks.
     *
     * @param {Uint8Array} indexes (the palette index of every pixel in an image)
     * @param {number} cx (width of the image)
     * @param {number} xMin (left edge of the rectangle)
     * @param {number} yMin (top edge of the rectangle)
     * @param {number} cxFrame (width of the rectangle)
     * @param {number} cyFrame (height of the rectangle)
     * @param {number} nBits (bits in a palette index; at least 2)
     * @param {Array.<number>} ab (the file's bytes)
     */
    static compress(indexes, cx, xMin, yMin, cxFrame, cyFrame, nBits, ab)
    {
        let codeClear = 1 << nBits, codeEnd = codeClear + 1;
        let codeNext = codeEnd + 1, nCodeBits = nBits + 1;
        /**
         * The codes are in a hash table that's never more than half full, where each key is a code
         * and the palette index that follows it.
         */
        let keys = new Int32Array(GIFLib.HASH_SIZE).fill(-1);
        let codes = new Uint16Array(GIFLib.HASH_SIZE);
        let bits = 0, nBitsOut = 0, iBlock = -1;
        let addByte = function(b) {
            if (iBlock < 0 || ab[iBlock] == 255) {
                iBlock = ab.length;
                ab.push(0);
            }
            ab.push(b);
            ab[iBlock]++;
        };
        let addCode = function(code) {
            bits |= code << nBitsOut;
            nBitsOut += nCodeBits;
            while (nBitsOut >= 8) {
                addByte(bits & 0xff);
                bits >>>= 8;
                nBitsOut -= 8;
            }
        };
        ab.push(nBits);
        addCode(codeClear);
        let prefix = -1;
        for (let y = yMin; y < yMin + cyFrame; y++) {
            let i = y * cx + xMin;
            for (let x = 0; x < cxFrame; x++) {
                let index = indexes[i++];
                if (prefix < 0) {
                    prefix = index;
                    continue;
                }
                let key = (prefix << 8) | index;
                let iHash = Math.imul(key, 0x9e3779b1) >>> GIFLib.HASH_SHIFT;
                while (keys[iHash] != key && keys[iHash] != -1) {
                    iHash = (iHash + 1) & (GIFLib.HASH_SIZE - 1);
                }
                if (keys[iHash] == key) {
                    prefix = codes[iHash];
                    continue;
                }
                addCode(prefix);
                if (codeNext < 4096) {
                    /**
                     * A decoder adds this code one step later, so codes get wider when the next code to
                     * add no longer fits, not when a code that large is first written.
                     */
                    if (codeNext >= (1 << nCodeBits)) nCodeBits++;
                    keys[iHash] = key;
                    codes[iHash] = codeNext++;
                } else {
                    addCode(codeClear);
                    keys.fill(-1);
                    codeNext = codeEnd + 1;
                    nCodeBits = nBits + 1;
                }
                prefix = index;
            }
        }
        addCode(prefix);
        addCode(codeEnd);
        if (nBitsOut) addByte(bits & 0xff);
        ab.push(0);
    }
}

GIFLib.MIN_DELAY = 2;           // the shortest delay that browsers honor, in hundredths of a second
GIFLib.HASH_SIZE = 8192;        // twice the number of LZW codes, and a power of two
GIFLib.HASH_SHIFT = 19;         // 32 minus the number of bits in a hash table index
