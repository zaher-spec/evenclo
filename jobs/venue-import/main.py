#!/usr/bin/env python3
"""jobs/venue-import/main.py — Venue Maps 2.0 plan importer.

Reads SOURCE_URL (a DXF, DWG, vector PDF or SVG), converts it to the flat JSON
venue-import.js reads back, and writes it to RESULT_PATH. No database access,
no secrets: everything this job needs arrives as plain env vars, and nothing
it produces is trusted uninspected — routes/venue-studio.js's layer-mapping
wizard is the human step, same "propose, never insert" contract
seating-vision.js uses for a hand-drawn plan.

Frame: every output point is in METRES, origin at the top-left of `bounds`,
x right, y DOWN — the level-metres frame docs/VENUE_MAPS_2_SPEC.md §1 defines.
DXF/DWG are CAD's y-up, so those get an explicit flip about the drawing's own
bounding box. PDF/SVG are already y-down (pdftocairo -svg renders that way),
so those paths are only scaled and shifted to the bounding box, never flipped.
See README.md for the GPL/AGPL license-isolation rules this file must keep.
"""
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

MAX_POINTS = 200_000

# DXF header var $INSUNITS -> metres per drawing unit. 0 (unitless) is treated
# as metres, the least-wrong silent default for a plan with no stated scale.
INSUNITS_TO_M = {
    0: 1.0, 1: 0.0254, 2: 0.3048, 3: 1609.344,
    4: 0.001, 5: 0.01, 6: 1.0, 8: 0.9144,
}

NUM = r'[-+]?[0-9]*\.?[0-9]+(?:[eE][-+]?[0-9]+)?'
NUM_RE = re.compile(NUM)


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ── fetch / write, gs:// or a plain path/URL ──────────────────────────────

def _split_gs(url):
    rest = url[len('gs://'):]
    i = rest.index('/')
    return rest[:i], rest[i + 1:]


def fetch_source(url, dest):
    if url.startswith('gs://'):
        from google.cloud import storage
        bucket, blob = _split_gs(url)
        storage.Client().bucket(bucket).blob(blob).download_to_filename(str(dest))
    elif url.startswith('http://') or url.startswith('https://') or url.startswith('file://'):
        urllib.request.urlretrieve(url, str(dest))
    else:
        # a bare local path, for the docker-run-locally case in README.md
        dest.write_bytes(Path(url).read_bytes())


def write_result(path, payload):
    data = json.dumps(payload).encode('utf-8')
    if path.startswith('gs://'):
        from google.cloud import storage
        bucket, blob = _split_gs(path)
        storage.Client().bucket(bucket).blob(blob).upload_from_string(
            data, content_type='application/json')
    else:
        Path(path).write_bytes(data)


# ── shared: raw entities (drawing units) -> the output frame (metres) ────
# raw_entities: list of (layer, kind, closed, points[(x,y)...], text|None)
# kind is 'poly' | 'line' | 'text'; `closed` only means anything for 'poly'.

def scale_and_frame(raw_entities, scale, flip_y):
    all_x, all_y = [], []
    for _, _, _, pts, _ in raw_entities:
        for x, y in pts:
            all_x.append(x * scale)
            all_y.append(y * scale)
    if not all_x:
        return {'units_to_m': scale,
                'bounds': {'minx': 0, 'miny': 0, 'maxx': 0, 'maxy': 0},
                'layers': [], 'entities': []}

    minx, maxx = min(all_x), max(all_x)
    miny, maxy = min(all_y), max(all_y)

    def to_frame(x, y):
        xm, ym = x * scale, y * scale
        ox = xm - minx
        oy = (maxy - ym) if flip_y else (ym - miny)
        return [round(ox, 4), round(oy, 4)]

    entities, layer_counts, total_points = [], {}, 0
    for layer, kind, closed, pts, text in raw_entities:
        if total_points >= MAX_POINTS:
            break   # ponytail: truncates the tail of a huge plan rather than
                     # rejecting it outright; MAX_POINTS is generous for any
                     # real floor plan (a large ballroom is ~200 tables).
        points = [to_frame(x, y) for x, y in pts]
        total_points += len(points)
        if kind == 'text':
            etype = 'text'
        elif kind == 'line':
            etype = 'line'
        else:
            etype = 'polygon' if closed else 'polyline'
        entity = {'layer': layer or '0', 'type': etype, 'closed': bool(closed), 'points': points}
        if text is not None:
            entity['text'] = text
        entities.append(entity)
        layer_counts[layer or '0'] = layer_counts.get(layer or '0', 0) + 1

    return {
        'units_to_m': scale,
        'bounds': {'minx': 0, 'miny': 0, 'maxx': round(maxx - minx, 4), 'maxy': round(maxy - miny, 4)},
        'layers': [{'name': k, 'count': v} for k, v in sorted(layer_counts.items())],
        'entities': entities,
    }


# ── DXF (and DWG, via dwg2dxf first) ──────────────────────────────────────

def dwg_to_dxf(dwg_path):
    dxf_path = dwg_path.with_suffix('.dxf')
    try:
        subprocess.run(['dwg2dxf', '-o', str(dxf_path), str(dwg_path)],
                        check=True, capture_output=True)
    except FileNotFoundError:
        raise RuntimeError('dwg2dxf not found -- is libredwg-tools installed in this image?')
    return dxf_path


def read_dxf(dxf_path):
    import ezdxf
    doc = ezdxf.readfile(str(dxf_path))
    msp = doc.modelspace()
    insunits = doc.header.get('$INSUNITS', 0)
    scale = INSUNITS_TO_M.get(insunits, 1.0)

    raw = []
    for e in msp:
        layer = e.dxf.layer
        t = e.dxftype()
        if t == 'LWPOLYLINE':
            pts = [(p[0], p[1]) for p in e.get_points('xy')]
            raw.append((layer, 'poly', bool(e.closed), pts, None))
        elif t == 'POLYLINE':
            pts = [(v.dxf.location.x, v.dxf.location.y) for v in e.vertices]
            raw.append((layer, 'poly', bool(e.is_closed), pts, None))
        elif t == 'LINE':
            raw.append((layer, 'line', False,
                        [(e.dxf.start.x, e.dxf.start.y), (e.dxf.end.x, e.dxf.end.y)], None))
        elif t in ('TEXT', 'MTEXT'):
            ins = e.dxf.insert
            text = e.plain_text() if t == 'MTEXT' else e.dxf.text
            raw.append((layer, 'text', False, [(ins.x, ins.y)], text))
        # ponytail: CIRCLE/ARC/INSERT (block references) are not tessellated --
        # walls and room outlines are almost always LWPOLYLINE/LINE. Add
        # tessellation here if a real DWG turns up needing it.
    return scale_and_frame(raw, scale, flip_y=True)


# ── SVG (direct upload, or pdftocairo's PDF->SVG output) ──────────────────
# A tiny 2x3 affine stack, because pdftocairo -svg (and hand-authored SVG)
# nest transforms on <g> elements, and ignoring them silently mis-places every
# point. Composition order matches SVG's own: child transform is applied
# first, then the parent's.

IDENT = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)


def mat_mul(a, b):
    a0, a1, a2, a3, a4, a5 = a
    b0, b1, b2, b3, b4, b5 = b
    return (
        a0 * b0 + a2 * b1, a1 * b0 + a3 * b1,
        a0 * b2 + a2 * b3, a1 * b2 + a3 * b3,
        a0 * b4 + a2 * b5 + a4, a1 * b4 + a3 * b5 + a5,
    )


def apply_mat(m, x, y):
    a, b, c, d, e, f = m
    return a * x + c * y + e, b * x + d * y + f


def parse_transform(s):
    m = IDENT
    if not s:
        return m
    for kind, args in re.findall(r'(translate|scale|matrix|rotate)\(([^)]*)\)', s):
        vals = [float(v) for v in NUM_RE.findall(args)]
        if kind == 'translate' and vals:
            tx = vals[0]; ty = vals[1] if len(vals) > 1 else 0.0
            m = mat_mul(m, (1, 0, 0, 1, tx, ty))
        elif kind == 'scale' and vals:
            sx = vals[0]; sy = vals[1] if len(vals) > 1 else sx
            m = mat_mul(m, (sx, 0, 0, sy, 0, 0))
        elif kind == 'matrix' and len(vals) >= 6:
            m = mat_mul(m, tuple(vals[:6]))
        elif kind == 'rotate' and vals:
            a = math.radians(vals[0])
            m = mat_mul(m, (math.cos(a), math.sin(a), -math.sin(a), math.cos(a), 0, 0))
    return m


# Straight-edge subset of the path grammar: M/L/H/V/Z, absolute and relative.
# Curve commands (C/S/Q/T/A) keep only their endpoint -- see README.md.
def parse_svg_path(d):
    tokens = re.findall(r'[MmLlHhVvCcSsQqTtAaZz]|' + NUM, d)
    subpaths = []
    cur = []
    start = (0.0, 0.0)
    x = y = 0.0
    cmd = None
    i = 0

    def take(n):
        nonlocal i
        vals = [float(tokens[i + k]) for k in range(n)]
        i += n
        return vals

    while i < len(tokens):
        tok = tokens[i]
        if len(tok) == 1 and tok.isalpha():
            cmd = tok
            i += 1
            if cmd in ('Z', 'z'):
                # Z takes no arguments, so it must close right here -- deferring
                # to "handle it once we see the next token" (what every other
                # command below does) means a path ending in Z never closes.
                if cur:
                    subpaths.append((cur, True))
                cur = []
                x, y = start
            continue
        if cmd in ('M', 'm'):
            dx, dy = take(2)
            x, y = (dx, dy) if cmd == 'M' else (x + dx, y + dy)
            if cur:
                subpaths.append((cur, False))
            cur = [(x, y)]
            start = (x, y)
            cmd = 'L' if cmd == 'M' else 'l'   # implicit further pairs are lineto
        elif cmd in ('L', 'l'):
            dx, dy = take(2)
            x, y = (dx, dy) if cmd == 'L' else (x + dx, y + dy)
            cur.append((x, y))
        elif cmd in ('H', 'h'):
            (dx,) = take(1)
            x = dx if cmd == 'H' else x + dx
            cur.append((x, y))
        elif cmd in ('V', 'v'):
            (dy,) = take(1)
            y = dy if cmd == 'V' else y + dy
            cur.append((x, y))
        elif cmd in ('C', 'c'):
            vals = take(6)
            x, y = (vals[4], vals[5]) if cmd == 'C' else (x + vals[4], y + vals[5])
            cur.append((x, y))
        elif cmd in ('S', 's', 'Q', 'q'):
            vals = take(4)
            x, y = (vals[2], vals[3]) if cmd in ('S', 'Q') else (x + vals[2], y + vals[3])
            cur.append((x, y))
        elif cmd in ('T', 't'):
            vals = take(2)
            x, y = vals if cmd == 'T' else (x + vals[0], y + vals[1])
            cur.append((x, y))
        elif cmd in ('A', 'a'):
            vals = take(7)
            x, y = (vals[5], vals[6]) if cmd == 'A' else (x + vals[5], y + vals[6])
            cur.append((x, y))
        else:
            # Z/z is handled above, immediately, since it takes no arguments.
            i += 1
    if cur:
        subpaths.append((cur, False))
    return subpaths


def _local(tag):
    return tag.split('}', 1)[1] if '}' in tag else tag


def read_svg(path, units_to_m, flip_y):
    tree = ET.parse(str(path))
    root = tree.getroot()
    raw = []

    def walk(el, m, layer):
        tag = _local(el.tag)
        m = mat_mul(m, parse_transform(el.get('transform')))
        lid = el.get('id')
        this_layer = lid if (tag == 'g' and lid) else layer

        if tag == 'path' and el.get('d'):
            for pts, closed in parse_svg_path(el.get('d')):
                raw.append((this_layer, 'poly', closed, [apply_mat(m, px, py) for px, py in pts], None))
        elif tag == 'line':
            x1, y1, x2, y2 = (float(el.get(k, '0')) for k in ('x1', 'y1', 'x2', 'y2'))
            raw.append((this_layer, 'line', False, [apply_mat(m, x1, y1), apply_mat(m, x2, y2)], None))
        elif tag in ('polyline', 'polygon'):
            nums = [float(v) for v in NUM_RE.findall(el.get('points') or '')]
            pts = [(nums[k], nums[k + 1]) for k in range(0, len(nums) - 1, 2)]
            raw.append((this_layer, 'poly', tag == 'polygon', [apply_mat(m, px, py) for px, py in pts], None))
        elif tag == 'rect':
            x0 = float(el.get('x', '0')); y0 = float(el.get('y', '0'))
            w = float(el.get('width', '0')); h = float(el.get('height', '0'))
            corners = [(x0, y0), (x0 + w, y0), (x0 + w, y0 + h), (x0, y0 + h)]
            raw.append((this_layer, 'poly', True, [apply_mat(m, px, py) for px, py in corners], None))
        elif tag == 'text':
            xv = (el.get('x', '0') or '0').split()[0]
            yv = (el.get('y', '0') or '0').split()[0]
            text = ''.join(el.itertext()).strip()
            if text:
                raw.append((this_layer, 'text', False, [apply_mat(m, float(xv), float(yv))], text))

        for child in el:
            walk(child, m, this_layer)

    walk(root, IDENT, 'layer0')
    return scale_and_frame(raw, units_to_m, flip_y)


def main():
    source_url = os.environ.get('SOURCE_URL')
    kind = (os.environ.get('KIND') or '').lower()
    result_path = os.environ.get('RESULT_PATH')
    if not source_url or not kind or not result_path:
        log('SOURCE_URL, KIND and RESULT_PATH are all required')
        sys.exit(1)
    if kind not in ('dxf', 'dwg', 'pdf', 'svg'):
        log(f'unknown KIND {kind!r} -- expected dxf, dwg, pdf or svg')
        sys.exit(1)

    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp = Path(tmp_dir)
        src = tmp / f'source.{kind}'
        log(f'fetching {source_url}')
        fetch_source(source_url, src)

        if kind == 'dwg':
            log('dwg2dxf ...')
            result = read_dxf(dwg_to_dxf(src))
        elif kind == 'dxf':
            result = read_dxf(src)
        elif kind == 'pdf':
            svg_path = tmp / 'source.svg'
            try:
                subprocess.run(['pdftocairo', '-svg', str(src), str(svg_path)],
                                check=True, capture_output=True)
            except FileNotFoundError:
                raise RuntimeError('pdftocairo not found -- is poppler-utils installed in this image?')
            result = read_svg(svg_path, units_to_m=0.0254 / 72, flip_y=False)   # PDF points
        else:  # svg
            result = read_svg(src, units_to_m=0.0254 / 96, flip_y=False)       # assume 96 DPI

        log(f'writing result to {result_path} ({len(result["entities"])} entities)')
        write_result(result_path, result)
        log('done')


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as e:
        stderr = e.stderr.decode('utf-8', 'replace') if e.stderr else str(e)
        log('subprocess failed:', stderr[:2000])
        sys.exit(1)
    except Exception as e:  # noqa: BLE001 -- last-resort, this job has no caller to report to but stderr
        log('import failed:', str(e))
        sys.exit(1)
