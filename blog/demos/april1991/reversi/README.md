April 1991 Windows NT (MIPS) running Reversi
============================================

Mirrored on 2026-12-20 from https://virtuallyfun.com/april1991/reversi/ (by neozeed, virtuallyfun.com).

| File           | Purpose                                                        |
|----------------|----------------------------------------------------------------|
| index.html     | Page UI (640x480 canvas, controls, debug log)                  |
| keyboard.js    | Browser key -> PS/2 set-2 scancode tables (`AprilKeyboard`)    |
| graphics.js    | UI logic; starts `worker.js`, renders frames, mouse/keyboard   |
| worker.js      | Web Worker; loads the emulator, fetches kernel + boot disk     |
| emulator.js    | Emscripten loader (`createAprilNT`), loads `emulator.wasm`     |
| emulator.wasm  | MIPS R3000 emulator                                            |
| kernel.elf     | April 1991 NT kernel (MIPS ELF)                                |
| gdi-boot.zip   | Boot files unpacked into a fresh 32 MiB C: disk in memory      |

The only change from the original is in index.html: the Cloudflare challenge
script that the origin server injects was removed.

The page must be served over HTTP(S), not file://, because it uses a Web Worker.
No special headers (COOP/COEP) are needed.  gdi-boot.zip is exempted from the
repo's `*.zip` rule in .gitignore.

Embed in a post with something like:

    <iframe src="/blog/demos/april1991/reversi/" width="720" height="800" style="border:0;max-width:100%"></iframe>
