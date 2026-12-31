---
layout: page
title: DEC PDP-11/70 with VT100 Terminal and Debugger
permalink: /machines/dec/pdp11/1170/vt100/debugger/
redirect_from: /devices/pdp11/machine/1170/vt100/debugger/
machines:
  - id: test1170
    type: pdp11
    debugger: true
    resume: 1
    config: /machines/dec/pdp11/1170/vt100/debugger/machine.xml
    connection: dl11->vt100.serialPort
  - id: vt100
    type: vt100
    name: DEC VT100
    config: /machines/dec/vt100/vt100.json
    layout: /_includes/machines/vt100/vt100-diag.html
    connection: serialPort->test1170.dl11
    resume: 1
---

This VT100 Terminal is connected to the PDP-11/70 below.

Both machines include a Debugger.  Machine configurations [without Debuggers](../) are also available.

{% include machine.html id="vt100" %}

{% include machine.html id="test1170" %}

{% include machines/pdp11/running-basic.md machine="PDP-11/70" vt100=true %}
