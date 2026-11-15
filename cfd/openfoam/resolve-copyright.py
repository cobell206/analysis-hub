#!/usr/bin/env python3
"""Resolves merge conflicts that are only copyright lines (each side added its own contributor) by keeping both.
Exits 1, leaving the file untouched, if any conflict hunk holds anything else."""
import re, sys
ok = True
for path in sys.argv[1:]:
    text = open(path).read()
    hunks = re.findall(r'<<<<<<< [^\n]*\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n', text, re.S)
    if not hunks or any(not all('Copyright' in l for l in (a + b).splitlines() if l.strip()) for a, b in hunks):
        ok = False; print(f'real conflict in {path}'); continue
    text = re.sub(r'<<<<<<< [^\n]*\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n', lambda m: m.group(1) + m.group(2), text, flags=re.S)
    open(path, 'w').write(text); print(f'kept both copyright lines in {path}')
sys.exit(0 if ok else 1)
