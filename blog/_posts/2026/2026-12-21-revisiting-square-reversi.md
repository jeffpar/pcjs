---
layout: post
title: "Revisiting Windows NT circa April 1991"
date: 2026-12-21 10:00:00
permalink: /blog/2026/12/21/
preview: /blog/images/Square-Reversi.png
description: "Square Reversi"
---

Back in 1991, I was part of a small Microsoft team (MVDM) working on a project nicknamed WOW ("Windows on Windows") whose goal was to run 16-bit Windows applications on Windows NT.  And because we were part of NT, that meant running them not only on native x86 hardware, but also on non-native hardware like MIPS-based systems.

Since I had already created a small x86 emulator a year or so earlier, I decided to port the emulator, along with the rest of the WOW binaries, to MIPS, and demonstrate our first 16-bit x86 Windows app, Reversi, running on a MIPS system.  This all happened in April 1991, and being the pack-rat that I sometimes was, I decided to zip up all the binaries onto 3 floppies and memorialize our little demo.

The disks sat in a box for over 20 years, until 2013 when I went on one of my sporadic "imaging" sprees, making digital copies of everything within reach.  Unfortunately, these particular disk images sat around for another 10 years, largely because none of the virtual machines on my website could make any use of them.  Then in 2023, I came across them again, and I decided they might have some historical value, so I [uploaded](https://github.com/jeffpar/pcjs-miscdisks/commit/745b046f85939929f6b87baa8e573d2517adc657) them.

I hadn't even gotten around to actually *listing* them anywhere before a few folks noticed the disks in the repository and became quite interested in them.  I didn't even think the binaries on the disks were usable, so I was surprised to see that not only did someone (specifically, [hyenasky](https://github.com/hyenasky) and [substanc3](https://github.com/substanc3-dev)) manage to breathe life back into those old binaries, but that the files would become known (currently) as "[the earliest available build of Windows NT](https://betawiki.net/wiki/Windows_NT_3.1_April_1991_build)."

Fast forward to 2026 and [Neozeed](https://www.patreon.com/cw/virtuallyfun)'s "[Going back to Reversi](https://www.patreon.com/virtuallyfun/posts/going-back-to-178820663)" post.  I invite you to read his entire post, which I thoroughly enjoyed, where he describes the journey of taking the collective efforts of those intrepid developers from 2023 and producing a 2026 demo that not only recreates my team's 1991 demo, but also runs other software that we, back in 1991, could have hardly dreamed of existing, let alone running.

As an aside, I don't expect the notoriety of the April 1991 build to last indefinitely.  Just as the first unearthed copy of [Multitasking MS-DOS 4.00](https://www.pcjs.org/software/pcx86/sys/dos/microsoft/4.0M/) was soon followed by others, culminating in Microsoft's release of its [source code](https://github.com/microsoft/ms-dos), I have no doubt that earlier Windows NT builds will surface as well, perhaps even from Microsoft itself, if it continues its commitment to sharing and preserving past works.

Neozeed's original demo is available at [https://virtuallyfun.com/april1991/reversi/](https://virtuallyfun.com/april1991/reversi/), which I have also reproduced below.

<iframe src="/blog/demos/april1991/reversi/" title="Windows NT (April 1991) running Reversi" width="100%" height="820" style="border:0" loading="lazy"></iframe>
