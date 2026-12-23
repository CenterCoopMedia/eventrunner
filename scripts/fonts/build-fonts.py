#!/usr/bin/env python3
"""Make every bundled theme font from its recorded source (#1877).

    python3 -m venv /tmp/fonts && /tmp/fonts/bin/pip install -r scripts/fonts/requirements.txt
    /tmp/fonts/bin/python scripts/fonts/build-fonts.py            # write apps/web/public/fonts
    /tmp/fonts/bin/python scripts/fonts/build-fonts.py --check    # fail if a file differs from a fresh build

`fonts.json` lists each file once: its source, the source's SHA-256, its upstream and
version, and what the cut does to it. A source is a git blob (the file as it was
first committed here) or a URL. Either way the bytes must match the SHA-256, so a
build never starts from a file nobody checked. A new face gets a row and runs
through the same steps:

1. A variable face is clipped to the weights the theme declares (`clip`), unless the
   clip would move its default instance and so its advance widths (Source Sans 3).
2. Every character the source maps stays (the build fails if one is lost) and every
   OpenType feature stays.
3. Hinting stays where `hinting` is true, which is every row today: Windows at 100%
   scale uses it, and unhinted text looked a little softer there.
4. Kerning stays between the characters English and Spanish text uses. A pair with
   any other letter is dropped; the letter itself stays, unkerned. Glyph-pair
   kerning is most of a face like Merriweather (20,156 pairs), and an English or
   Spanish page never draws most of those pairs.
5. A family with a Reserved Font Name gets the `rename` name inside the file (OFL
   1.1, condition 3). The CSS family name the theme uses does not change.
6. Each family's licence travels as `licenses/<family>-OFL.txt`, with the source's
   own copyright line.
"""
import argparse
import hashlib
import io
import json
import subprocess
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = Path(__file__).resolve().parents[2]
FONTS = ROOT / 'apps/web/public/fonts'
MANIFEST = Path(__file__).with_name('fonts.json')
OFL = Path(__file__).with_name('OFL-1.1.txt')

# The characters whose pairs keep their kerning: ASCII, Spanish letters and signs,
# and the typography both languages set (quotes, dashes, ellipsis, ordinals).
KERNED = set(range(0x20, 0x7F)) | {ord(c) for c in 'áéíóúüñÁÉÍÓÚÜÑ¿¡«»ºª°·–—‘’‚“”„…‹›€'}

# name IDs that carry the family name: family, unique id, full name, PostScript
# name, typographic family, Mac full name, WWS family, variations PostScript
# prefix. The copyright notice (0) keeps the Reserved Font Name, as it must.
FAMILY_NAME_IDS = (1, 3, 4, 6, 16, 18, 21, 25)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def source_bytes(row):
    source = row['source']
    if 'blob' in source:
        data = subprocess.run(['git', 'cat-file', 'blob', source['blob']], cwd=ROOT,
                              check=True, capture_output=True).stdout
    else:
        import urllib.request
        with urllib.request.urlopen(source['url'], timeout=60) as response:
            data = response.read()
    if sha256(data) != source['sha256']:
        sys.exit(f"{row['file']}: the source does not match its recorded SHA-256")
    return data


def prune_kerning(font):
    """Drop glyph-pair kerning with a glyph outside KERNED. Returns (kept, dropped)."""
    if 'GPOS' not in font:
        return 0, 0
    kerned = {name for code, name in font.getBestCmap().items() if code in KERNED}
    gpos = font['GPOS'].table
    lookups = {i for record in gpos.FeatureList.FeatureRecord if record.FeatureTag == 'kern'
               for i in record.Feature.LookupListIndex}
    kept = dropped = 0
    for i in sorted(lookups):
        lookup = gpos.LookupList.Lookup[i]
        for sub in lookup.SubTable:
            kind = sub.ExtensionLookupType if lookup.LookupType == 9 else lookup.LookupType
            sub = sub.ExtSubTable if lookup.LookupType == 9 else sub
            # Class kerning (format 2) is compact already and stays whole.
            if kind != 2 or sub.Format != 1:
                continue
            firsts, sets = [], []
            for first, pairset in zip(sub.Coverage.glyphs, sub.PairSet):
                records = [record for record in pairset.PairValueRecord
                           if first in kerned and record.SecondGlyph in kerned]
                kept += len(records)
                dropped += len(pairset.PairValueRecord) - len(records)
                if records:
                    pairset.PairValueRecord, pairset.PairValueCount = records, len(records)
                    firsts.append(first)
                    sets.append(pairset)
            sub.Coverage.glyphs, sub.PairSet, sub.PairSetCount = firsts, sets, len(sets)
    return kept, dropped


def rename(font, reserved, old, new):
    """Replace the family name `old` with `new`, then refuse a name that still holds `reserved`."""
    for record in font['name'].names:
        if record.nameID in FAMILY_NAME_IDS:
            text = record.toUnicode()
            compact = new.replace(' ', '')
            # PostScript names (6, 25) and the unique id (3) hold no spaces.
            if record.nameID in (3, 6, 25):
                record.string = text.replace(old.replace(' ', ''), compact).replace(old, compact)
            else:
                record.string = text.replace(old, new)
    for record in font['name'].names:
        if record.nameID in FAMILY_NAME_IDS and reserved.replace(' ', '') in record.toUnicode().replace(' ', ''):
            sys.exit(f'the Reserved Font Name {reserved} is still in name {record.nameID}: {record.toUnicode()}')


def build(row):
    data = source_bytes(row)
    font = TTFont(io.BytesIO(data), recalcTimestamp=False)
    before = set(font.getBestCmap())
    if row.get('clip'):
        font = instancer.instantiateVariableFont(font, {axis: tuple(limits) for axis, limits in row['clip'].items()})
        # The subsetter reads gvar lazily, and a clipped font's lazy table lacks
        # the glyphs with no variation left; a saved copy has them all.
        clipped = io.BytesIO()
        font.save(clipped)
        font = TTFont(io.BytesIO(clipped.getvalue()), recalcTimestamp=False)
    options = subset.Options()
    options.layout_features = ['*']
    options.name_IDs = ['*']
    options.name_languages = ['*']
    options.name_legacy = True
    options.notdef_outline = True
    options.glyph_names = False
    options.hinting = bool(row.get('hinting'))
    options.desubroutinize = True
    options.flavor = 'woff2'
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=before)
    subsetter.subset(font)
    kept, dropped = prune_kerning(font)
    if row.get('rename'):
        rename(font, row['rfn'], row['rename']['from'], row['rename']['to'])
    after = set(font.getBestCmap())
    if after != before:
        sys.exit(f"{row['file']}: characters changed: lost {sorted(before - after)}, gained {sorted(after - before)}")
    out = io.BytesIO()
    font.flavor = 'woff2'
    font.save(out)
    return out.getvalue(), len(data), kept, dropped, len(after)


def licence(row, copyright_line):
    return copyright_line.strip() + '\n\n' + OFL.read_text(encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--check', action='store_true', help='fail if a bundled file differs from a fresh build')
    parser.add_argument('--only', help='build one file')
    args = parser.parse_args()
    rows = json.loads(MANIFEST.read_text(encoding='utf-8'))['fonts']
    failed = []
    for row in rows:
        if args.only and row['file'] != args.only:
            continue
        built, source_size, kept, dropped, characters = build(row)
        target = FONTS / f"{row['file']}.woff2"
        note = f"{row['file']}: {source_size / 1024:.1f} KB -> {len(built) / 1024:.1f} KB, {characters} characters, kerning pairs kept {kept}, dropped {dropped}"
        if args.check:
            if not target.is_file() or target.read_bytes() != built:
                failed.append(row['file'])
                note += '  DIFFERS'
        else:
            target.write_bytes(built)
        print(note)
        if row.get('licence'):
            font = TTFont(io.BytesIO(source_bytes(row)))
            text = licence(row, font['name'].getDebugName(0) or '')
            path = FONTS / 'licenses' / row['licence']
            if args.check:
                if not path.is_file() or path.read_text(encoding='utf-8') != text:
                    failed.append(row['licence'])
            else:
                path.write_text(text, encoding='utf-8')
    if failed:
        sys.exit('differs from a fresh build: ' + ', '.join(failed))


if __name__ == '__main__':
    main()
