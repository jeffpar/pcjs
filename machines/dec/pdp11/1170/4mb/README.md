---
layout: page
title: DEC PDP-11/70 with 4Mb and Front Panel
permalink: /machines/dec/pdp11/1170/4mb/
redirect_from: /devices/pdp11/machine/1170/4mb/
machines:
  - id: test1170
    type: pdp11
    config: /machines/dec/pdp11/1170/4mb/machine.xml
    autoMount:
      RL0:
        path: /decdisks/pdp11/rl01k/RL01K-RSTS-V70.json
---

{% include machine.html id="test1170" %}

{% include machines/pdp11/running-basic.md machine="PDP-11/70" %}
