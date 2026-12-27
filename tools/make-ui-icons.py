#!/usr/bin/env python3
"""Writes extension/icons.js: the interface icons, from Streamline Flex in duo tone.

Usage: npm pack @iconify-json/streamline-flex-color, unpack it, then
       python3 tools/make-ui-icons.py path/to/package/icons.json
The trading tools the pack has no icon for are drawn below on its grid: 14 px box, 1 px round strokes, tinted fills."""
import json, pathlib, re, sys

PACK = {  # Bracket's name -> the pack's
    'cursor': 'location-target-2', 'rect': 'align-selection', 'brush': 'paintbrush-2', 'text': 'text-style', 'stay': 'pen-1',
    'lock': 'padlock-square-1', 'eyeOff': 'invisible-1', 'trash': 'recycle-bin-3', 'favbar': 'multiple-stars', 'search': 'magnifying-glass',
    'ind': 'graph-dot', 'undo': 'rotate-left', 'camera': 'camera-1', 'full': 'arrow-expand', 'sliders': 'horizontal-slider-2',
    'list': 'table', 'trade': 'investing-and-banking', 'tape': 'stopwatch', 'shield': 'shield-1', 'target': 'target',
    'limits': 'stopwatch-three-quarter', 'chart': 'graph-bar-increase-square', 'bell': 'bell', 'page': 'browser-dashboard',
}
S = 'stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"'
line = lambda d: f'<path {S} d="{d}"/>'
tint = lambda d: f'<path class="t" d="{d}"/>'
both = lambda d: tint(d) + line(d)
node = lambda x, y, r=1.5: both(f'M{x - r:g} {y:g}a{r:g} {r:g} 0 1 0 {2 * r:g} 0a{r:g} {r:g} 0 1 0 {-2 * r:g} 0')
box = lambda x, y, w, h, r=.9: (f'M{x + r:g} {y:g}h{w - 2 * r:g}a{r:g} {r:g} 0 0 1 {r:g} {r:g}v{h - 2 * r:g}a{r:g} {r:g} 0 0 1 {-r:g} {r:g}'
                                f'h{-(w - 2 * r):g}a{r:g} {r:g} 0 0 1 {-r:g} {-r:g}v{-(h - 2 * r):g}a{r:g} {r:g} 0 0 1 {r:g} {-r:g}Z')
FRAME = 'M7 13.25c4.6 0 6.25-1.65 6.25-6.25S11.6.75 7 .75S.75 2.400.75 7S2.400 13.25 7 13.25'
STAR = 'M6.3 1.250a.78.78 0 0 1 1.400 0l1.450 2.950l3.250.480a.78.78 0 0 1 .430 1.330l-2.350 2.300l.550 3.230a.78.78 0 0 1-1.130.820L7 10.830l-2.900 1.530a.78.78 0 0 1-1.130-.820l.550-3.230L1.170 6.010a.78.78 0 0 1 .430-1.330l3.250-.480Z'
OWN = {
    'trend': line('M3.8 10.2l6.4-6.4') + node(2.75, 11.25) + node(11.25, 2.75),
    'ray': line('M3.8 10.2l2.150-2.150M8.050 5.950L13.250.75') + node(2.75, 11.25) + node(7, 7),
    'hline': line('M.75 7h4.750M8.500 7h4.750') + node(7, 7),
    'hray': line('M3.750 7h9.500') + node(2.25, 7),
    'vline': line('M7 .75v4.750M7 8.500v4.750') + node(7, 7),
    'fib': line('M4 1.750h9.250M.75 5.250h12.500M.75 8.750h12.500M.75 12.250H10') + node(2.25, 1.75, 1.25) + node(11.75, 12.25, 1.25),
    'long': tint('M.75 7V2.600C.75 1.500 1.500.75 2.600.75h8.800c1.100 0 1.850.750 1.850 1.850V7Z') + line(box(.75, .75, 12.5, 12.5, 1.85)) + line('M.75 8.750h12.500M7 6.250V3m-1.750 1.500L7 2.750L8.750 4.500'),
    'short': tint('M.75 7v4.400c0 1.100.750 1.850 1.850 1.850h8.800c1.100 0 1.850-.750 1.850-1.850V7Z') + line(box(.75, .75, 12.5, 12.5, 1.85)) + line('M.75 5.250h12.500M7 7.750V11m-1.750-1.500L7 11.250L8.750 9.500'),
    'measure': both('M9.300 1.100a1.200 1.200 0 0 1 1.700 0L12.900 3a1.200 1.200 0 0 1 0 1.700L4.700 12.900a1.200 1.200 0 0 1-1.700 0L1.100 11a1.200 1.200 0 0 1 0-1.700Z') + line('M3.200 7.200l1.300 1.300M5.250 5.150l1.900 1.900M7.300 3.100l1.300 1.300'),
    'magnet': both('M1.250 1.500h3.250v5.250a2.500 2.500 0 0 0 5 0V1.500h3.250v5.250a5.750 5.750 0 0 1-11.500 0Z') + line('M1.250 4.250H4.500M9.500 4.250h3.250'),
    'olines': line('M.75 3.250h6M.75 10.750h6') + both(box(8.75, 1.25, 4.5, 4)) + both(box(8.75, 8.75, 4.5, 4)),
    'candles': line('M4 .75v2M4 9.750v2.500M10 1.750v2.500M10 11.250v2') + both(box(2.25, 2.75, 3.5, 7)) + both(box(8.25, 4.25, 3.5, 7)),
    'hollow': line('M4 .75v2M4 9.750v2.500M10 1.750v2.500M10 11.250v2') + line(box(2.25, 2.75, 3.5, 7)) + line(box(8.25, 4.25, 3.5, 7)),
    'bars': line('M4 1.250v10.500M1.750 3.500H4M4 9.250h2.250M10 2.250v10.500M7.750 10.250H10M10 4.750h2.250'),
    'line': line('M.75 10.750l3.500-4.500l3 2.500l6-6.500'),
    'area': tint('M.75 10.750l3.500-4.500l3 2.500l6-6.500v11H.75Z') + line('M.75 10.750l3.500-4.500l3 2.500l6-6.500M.75 13.250h12.500'),
    'heikin': line('M2.500 6v.750M2.500 11.750v1.500M7 3v1M7 9v1.500M11.500.75v.500M11.500 6.250v1.500') + both(box(1, 6.75, 3, 5)) + both(box(5.5, 4, 3, 5)) + both(box(10, 1.25, 3, 5)),
    'footprint': line('M7 .75v12.500') + both(box(.75, 2, 4, 2.75)) + both(box(2, 8.75, 2.75, 2.75)) + both(box(9.25, 2, 2.75, 2.75)) + both(box(9.25, 8.75, 4, 2.75)),
    'depth': line('M.75 1.750h6M.75 4.750h3.500M.75 9.250h3.500M.75 12.250h6') + node(9.75, 7, 3.25),
    'book': both(box(.75, .75, 12.5, 2.75)) + both(box(.75, 5.625, 8, 2.75)) + both(box(.75, 10.5, 10.5, 2.75)),
    'eye': both('M13.25 7c0 1.05-2.798 4.75-6.25 4.75S.75 8.05.75 7S3.548 2.25 7 2.25s6.25 3.7 6.25 4.75') + node(7, 7, 2),  # the pack's open eye behind invisible-1
    'more': node(2, 7, 1) + node(7, 7, 1) + node(12, 7, 1),
    'star': both(STAR), 'x': line('m3 3 8 8m0-8-8 8'), 'plus': line('M7 2v10M2 7h10'), 'check': line('m2 7.500 3.400 3.300L12 3.250'),
    'down': line('M2.750 5 7 9.250 11.250 5'), 'up': line('M2.750 9 7 4.750 11.250 9'), 'chev': line('M3 0l7 7-7 7'),
}
FULL, V, H = tint(FRAME) + line(FRAME), 'M7 .75v12.500', 'M.75 7h12.500'
LAYOUTS = {'1': FULL, '2h': FULL + line(V), '2v': FULL + line(H), '3': FULL + line(V) + line('M7 7h6.250'), '4': FULL + line(V + H)}

def main():
    pack = json.loads(pathlib.Path(sys.argv[1]).read_text())['icons']
    out = {}
    for name, src in PACK.items():
        b = pack[src]['body']
        for a, c in (('stroke="#4147d5"', 'stroke="currentColor"'), ('fill="#4147d5"', 'fill="currentColor"'), ('fill="#d7e0ff"', 'class="t"'), ('fill="#fff"', 'class="h"')):
            b = b.replace(a, c)
        assert not re.search('#[0-9a-f]{3}', b), f'{src}: a colour is left'
        out[name] = b
    out['redo'] = f'<g transform="matrix(-1 0 0 1 14 0)">{out["undo"]}</g>'
    out.update(OWN)
    # Our own numbers carry trailing zeros for alignment above; drop them.
    trim = lambda s: re.sub(r'(\.\d*?)0+(?=\D)', lambda m: '' if m[1] == '.' else m[1], s)
    out = {k: trim(v) if k in OWN else v for k, v in out.items()}
    rows = lambda d: ''.join(f"  {json.dumps(k)}: {json.dumps(v)},\n" for k, v in d.items())
    dest = pathlib.Path(__file__).resolve().parent.parent / 'extension/icons.js'
    dest.write_text('''// Interface icons, shared by the terminal and the settings: Streamline Flex (streamlinehq.com, CC BY 4.0) in duo tone, the
// trading tools the pack lacks are drawn on its grid. Written by tools/make-ui-icons.py: change them there.
// A 14 px drawing sits in a 21 px box, so an icon of size 28 is 19 px of ink with its margin.
const IC = {\n''' + rows(out) + '};\nconst LAYICON = {\n' + rows({k: trim(v) for k, v in LAYOUTS.items()}) + '''};
const svgIcon = (body, size) => `<svg class="ic" viewBox="-3.5 -3.5 21 21" width="${size}" height="${size}" fill="none" aria-hidden="true">${body}</svg>`;
const ICON = (name, size = 28) => svgIcon(IC[name], size);
const layIcon = (l) => svgIcon(LAYICON[l], 28);
''')
    print(dest, len(out), 'icons')

main()
