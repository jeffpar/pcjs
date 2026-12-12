# PCjs Regression Tests

These tests are part of the repository but not the website (`/tests` is excluded in `_config.yml`).

To run all of them from the root of the repository:

    npm test

or, to see progress, or to run only the tests whose names contain a given string:

    node tests/run.js --verbose
    node tests/run.js test386

The exit code is 0 only if every test that ran passed.  Each test saves its output in a `tmp` folder next to it
(`tmp` folders are ignored by git), and the path is shown when a test fails.

## Tests

### diskimage/lfn

Checks the long filename (LFN) helpers in [diskinfo.js](../machines/pcx86/modules/v3/diskinfo.js), and then uses
[diskimage.js](../tools/diskimage/) to build diskette images from a directory of files with long names, both with
and without `--lfn`.  Each image is examined with a FAT12 reader in the test itself (not DiskInfo), which reassembles
the LFN entries, verifies their checksums and the Windows-style short names, and reads back every file.  It takes
a few seconds.

### pcx86/test386

Runs [test386.asm](../software/pcx86/test/cpu/80386/test386.asm) as a ROM image in an
[80386 test machine](pcx86/test386/machine.json) under [pc.js](../tools/pc/), compares every record that it
prints to COM2 with [test386.txt](../software/pcx86/test/cpu/80386/test386.txt), which was captured on real
80386 hardware, and then checks that the CPU finished at test386's `spin` instruction rather than its `error`
loop.  It takes about 3½ minutes, most of which is spent sending about 2.2MB of output at 115200 baud.

If you change test386.asm, rebuild the binary and ROM image with `make bin/test386.json` in
`software/pcx86/test/cpu`.  Builds from different versions of NASM may encode some instructions differently,
which doesn't affect the results.

## Adding a Test

Add a module that exports `name`, `description`, and `run(root, options)`, which returns a Promise for
`{pass, message, log}`, and add its path to the list in [run.js](run.js).
