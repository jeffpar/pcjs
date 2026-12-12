/**
 * @fileoverview Glob helper for PCjs tools
 * @author Jeff Parsons
 * @copyright © 2012-2026 Jeff Parsons
 * @license MIT <https://www.pcjs.org/LICENSE.txt>
 *
 * These tools were written for glob 7's glob.sync(), which we replaced with glob 15 to pick up security fixes.
 * Our globSync() keeps the two glob 7 behaviors that the tools depend on: results are sorted the way glob 7
 * sorted them, and on Windows, backslashes are path separators (as they were in glob 7), so patterns built with
 * path.join() still work (glob 15 would otherwise treat each backslash as an escape character).
 */

import { globSync as globSyncLatest } from "glob";

/**
 * globSync(pattern, options)
 *
 * @param {string} pattern
 * @param {Object} [options] (glob options, eg, {follow: true}, {nodir: true}, etc)
 * @returns {Array.<string>}
 */
export function globSync(pattern, options = {})
{
    return globSyncLatest(pattern, { windowsPathsNoEscape: process.platform == "win32", ...options }).sort((a, b) => a.localeCompare(b, "en"));
}

export default { globSync, sync: globSync };
