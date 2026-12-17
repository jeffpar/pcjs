---
layout: page
title: COMPAQ DeskPro 386/20e with VGA Display
permalink: /machines/pcx86/compaq/deskpro386/20e/vga/
machines:
  - id: deskpro386-20e-vga
    type: pcx86
    config: /machines/pcx86/compaq/deskpro386/20e/vga/2048kb/machine.xml
    debugger: available
---

This DeskPro 386/20e configuration uses the 32KiB [system BIOS](/machines/pcx86/compaq/deskpro386/rom/20e/CQ320N2-HI.json5) extracted from the upper half of the 64KiB `Rev N.2` [COMPAQ DeskPro 386/20e ROM](/machines/pcx86/compaq/deskpro386/rom/20e/CQ320N2.json), dated April 10, 1989.  It is configured with a 20 MHz 80386, 2Mb of RAM, an IBM VGA connected to a VGA Color Display, an enhanced 101-key keyboard, and a PS/2 mouse connected to the 8042 auxiliary port.  Use **Keys** to open the on-screen keyboard.

{% include machine.html id="deskpro386-20e-vga" %}

This machine is also available with the [PCjs Debugger](?debugger=true) to help diagnose any DeskPro 386/20e compatibility issues.

The configuration also includes an unformatted "Type 5" [47Mb Hard Disk](/machines/pcx86/ibm/hdc/47mb/).  To create a single 47Mb partition, you must use [COMPAQ MS-DOS 3.31](/software/pcx86/sys/dos/compaq/3.31/) or newer; older versions of DOS could create partitions only up to 32Mb, and all partitions had to reside within the first 32Mb of disk space.
