{%- comment -%}
Parameters:
    machine: name of the PDP-11 (eg, "PDP-11/70"); the PDP-11/20 machines convert all input to upper-case
    vt100: true if the PDP-11 is connected to a VT100 (default is the machine's own text window)
    loaded: true if BASIC is already loaded into memory (default is to read it from paper tape)
{%- endcomment -%}
{%- assign basicMachine = page.machines | first -%}
### Running BASIC

{% if include.loaded -%}
[PDP-11 BASIC](/software/dec/pdp11/tapes/basic/) is already loaded into the {{ include.machine }}'s memory.  To run it:

 1. Click **Run**.  The text window should display:
{%- else -%}
To load and run [PDP-11 BASIC](/software/dec/pdp11/tapes/basic/) from paper tape:

 1. In the {{ include.machine }}'s paper tape controls, select "BASIC (Single User)" and click **Read**.  This stops the machine
    and reads the tape directly into memory.
 2. Click **Run**.  The {% if include.vt100 %}VT100{% else %}text window{% endif %} should display:
{%- endif %}

        PDP-11 BASIC, VERSION 007A
        *O

 3. Click the {% if include.vt100 %}VT100{% else %}text window{% if basicMachine.debugger %} (not the Debugger's command line){% endif %}{% endif %}, press RETURN, and BASIC should respond with `READY`.
{%- unless include.machine == "PDP-11/20" %}
 4. Turn on **CAPS LOCK**, because BASIC accepts only upper-case letters; every lower-case letter produces an `ERROR 3`.
{%- endunless %}

Then try typing a program:

    10 FOR I=1 TO 10
    20 PRINT I
    30 NEXT I
    LIST
    RUN

To stop a program that's running, press CTRL-P.
{%- if include.vt100 %}  To pause its output, press CTRL-S, and to resume, press CTRL-Q.{% endif %}
