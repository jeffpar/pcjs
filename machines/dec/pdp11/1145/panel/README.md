---
layout: page
title: DEC PDP-11/45 with 256Kb and Front Panel
permalink: /machines/dec/pdp11/1145/panel/
redirect_from: /devices/pdp11/machine/1145/panel/
machines:
  - id: test1145
    type: pdp11
    config: /machines/dec/pdp11/1145/panel/machine.xml
---

{% include machine.html id="test1145" %}

This machine is also available with our built-in [Debugger](debugger/).

Other interesting things to know about this machine:

  - It includes an [M9312 ROM](/machines/dec/pdp11/rom/M9312) at address 165000.  The exact ROM is [23-616F1](/machines/dec/pdp11/rom/M9312/23-616F1.txt).

{% include machines/pdp11/running-basic.md machine="PDP-11/45" %}
