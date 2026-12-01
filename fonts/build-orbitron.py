#!/usr/bin/env python3
"""Rebuild: pip install fonttools==4.61.1 brotli==1.2.0
Then run: python3 fonts/build-orbitron.py [--check]
"""

import argparse
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from urllib.request import urlopen

import brotli
import fontTools
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont


HERE = Path(__file__).resolve().parent
SOURCE = (
    'https://raw.githubusercontent.com/google/fonts/'
    '8b0a1d0f5983c89bc2b93f1b5fb55f9e252744b5/ofl/orbitron/'
)
NAME = 'Neon Rush Display'  # Orbitron is a Reserved Font Name under the OFL.
GLYPHS = set(range(0x20, 0x7F)) - {0x5E}  # Upstream does not contain ^ or U+00B7.


def fetch(path, digest):
    with urlopen(SOURCE + path, timeout=30) as response:
        data = response.read()
    if sha256(data).hexdigest() != digest:
        raise SystemExit(f'Unexpected SHA-256: {path}')
    return data


def build(source):
    with TTFont(BytesIO(source), recalcTimestamp=False) as font:
        # Preserve 500/700/900 in one file; normal-weight labels match 500 as before.
        instantiateVariableFont(font, {'wght': (500, 900)}, inplace=True, updateFontNames=True)
        # Keep attribution and license records verbatim. Other uses of the RFN
        # include family/PS records, the unique ID, and variable instance names.
        ps_names = {3, 6, 25} | {i.postscriptNameID for i in font['fvar'].instances}
        for rec in font['name'].names:
            if rec.nameID not in {0, 7, 8, 9, 10, 11, 12, 13, 14}:
                family = NAME.replace(' ', '') if rec.nameID in ps_names else NAME
                rec.string = rec.toUnicode().replace('Orbitron', family)
        options = subset.Options()
        options.name_IDs = ['*']
        options.name_languages = ['*']
        sub = subset.Subsetter(options=options)
        sub.populate(unicodes=GLYPHS)
        sub.subset(font)
        if set(font.getBestCmap()) != GLYPHS:
            raise SystemExit('Unexpected subset cmap')
        font.flavor = 'woff2'
        out = BytesIO()
        font.save(out)
        return out.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='compare without writing')
    args = parser.parse_args()
    if (fontTools.__version__, brotli.__version__) != ('4.61.1', '1.2.0'):
        raise SystemExit('Use fonttools==4.61.1 and brotli==1.2.0 for reproducible output')
    source = fetch('Orbitron%5Bwght%5D.ttf', 'f42db2dd16e642258e35782916eceb1dcdbea06fb958d77ad71dc5963587e8fd')
    license_text = fetch('OFL.txt', 'ab609b0e110d622435ff337cdf233288556e011bbf9bd0550be98846c0630819')
    for name, data in [('neon-rush-display.woff2', build(source)), ('OFL.txt', license_text)]:
        path = HERE / name
        if args.check:
            if not path.is_file() or path.read_bytes() != data:
                raise SystemExit(f'Rebuild mismatch: {path}')
        else:
            path.write_bytes(data)
        print(f'{name}: {len(data)} bytes, sha256 {sha256(data).hexdigest()}')


if __name__ == '__main__':
    main()
