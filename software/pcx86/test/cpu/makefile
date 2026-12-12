TOOLS = ../../../../tools

#
# The "PCx86 CPU Tests" diskette (CPUTESTS.json) is in the pcjs-diskettes repository, which is linked at
# /disks/diskettes, and it's built from the files in that diskette's archive/CPUTESTS folder.
#
DISKETTE = ../../../../disks/diskettes/pcx86/test/cpu

all: bin/id.com bin/test386.json

#
# TODO: Finish converting cpuid.asm to cpuid.nasm
#
bin/cpuid.com: cpuid.nasm
	nasm -f bin cpuid.nasm -l bin/cpuid.lst -o bin/cpuid.com

bin/id.com: id.asm
	nasm -f bin id.asm -l bin/id.lst -o bin/id.com

bin/test386.com: 80386/test386.asm ../inc/dos.inc ../inc/misc.inc ../inc/x86.inc
	nasm -i../inc/ -f bin 80386/test386.asm -l bin/test386.lst -o bin/test386.com

bin/test386.json: bin/test386.com
	node $(TOOLS)/fileimage/fileimage.js bin/test386.com bin/test386.json --decimal --overwrite --quiet

#
# "make diskette" copies the current files to the diskette's archive folder and rebuilds the diskette
# (the fixed label date ensures that rebuilding it from the same files produces the same image).
#
diskette: bin/id.com bin/test386.com
	cp -p cpuid.asm id.asm bin/id.com bin/test386.com $(DISKETTE)/archive/CPUTESTS/
	node $(TOOLS)/diskimage/diskimage.js $(DISKETTE)/archive/CPUTESTS/ $(DISKETTE)/CPUTESTS.json --label=CPUTESTS --labeldate=1989-09-27T03:00 --overwrite --quiet

.PHONY: all diskette
