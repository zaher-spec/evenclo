# venue-import

A Cloud Run **job** (not a service) for the Venue Maps 2.0 plan-import pipeline
(`docs/VENUE_MAPS_2_SPEC.md` §4, `docs/VENUE_MAPS_2.md` §4). It turns an
uploaded DXF, DWG, vector PDF or SVG into the flat JSON `venue-import.js`
reads back on the Node side. It has no database access and no secrets — it
takes a source URL, a kind and a result path as plain environment variables,
and writes one JSON file to GCS (or a local path, for testing).

## Why a separate job and a separate image

The API image (`node:20`, the repo root `Dockerfile`) never gets Python,
LibreDWG or poppler added to it. Two images built from the same
`cloudbuild.yaml` (`me-central1-docker.pkg.dev/evenclo-app/evenclo/api` and
`.../venue-import`) is the same rule the API/staging split already uses: one
file, `${_SFX}` for staging's own copy of the job, no forked build config to
drift.

## License isolation — read this before touching the Dockerfile

This job calls two **GPL** command-line tools as **separate OS processes**:

- `dwg2dxf` (LibreDWG, `libredwg-tools` on Debian) — DWG → DXF.
- `pdftocairo -svg` (poppler-utils) — vector PDF → SVG.

`main.py` talks to both over `subprocess`, reading their stdout/exit code and
the file they wrote — it never links against libredwg or poppler as a
library, and no GPL source is imported into or compiled with this Python
process. That is what keeps a GPL binary in this image from placing GPL
obligations on `main.py` itself: process isolation, not linking.

**`ezdxf`** (MIT) and **`google-cloud-storage`** (Apache-2.0) are ordinary
`pip` dependencies with no such concern.

**Do not add MuPDF, PyMuPDF (`fitz`), or anything built on them.** MuPDF is
AGPL, and AGPL's obligations extend to a network-facing service that merely
*calls* the library — exactly what this job is. `pdftocairo` does the same
job (PDF → raster/vector) under GPL, which is why it was picked instead.

If `libredwg-tools` turns out not to be packaged for whatever Debian release
`python:3.12-slim` pins (**unverified** — see the Dockerfile comment), build
LibreDWG from source in a builder stage rather than reaching for a MuPDF-based
converter:

```dockerfile
FROM debian:bookworm AS libredwg-build
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential autoconf automake libtool pkg-config \
      libxml2-dev python3-dev git ca-certificates \
    && git clone --depth 1 https://github.com/LibreDWG/libredwg.git /src \
    && cd /src && ./autogen.sh && ./configure --disable-bindings \
    && make -j"$(nproc)" && make install
# then COPY --from=libredwg-build /usr/local/bin/dwg2dxf /usr/local/bin/dwg2dxf
# (plus its shared libs under /usr/local/lib, or --disable-shared above)
```

## Input / output contract

Environment variables (all required):

| Var | Meaning |
|---|---|
| `SOURCE_URL` | `gs://bucket/object` or any `http(s)://`/`file://` URL of the uploaded plan |
| `KIND` | one of `dxf`, `dwg`, `pdf`, `svg` |
| `RESULT_PATH` | `gs://bucket/object.json` (or a local path) to write the result to |

Output JSON:

```json
{
  "units_to_m": 0.001,
  "bounds": { "minx": 0, "miny": 0, "maxx": 84.2, "maxy": 46.7 },
  "layers": [{ "name": "A-WALL", "count": 214 }],
  "entities": [
    { "layer": "A-WALL", "type": "polyline", "closed": false, "points": [[0,0],[10,0]] },
    { "layer": "A-AREA", "type": "polygon",  "closed": true,  "points": [[0,0],[5,0],[5,5],[0,5],[0,0]] },
    { "layer": "A-ANNO-TEXT", "type": "text", "closed": false, "points": [[2,2]], "text": "Hall 3" }
  ]
}
```

Every point is in **metres**, in the level frame the rest of Venue Maps 2.0
uses: origin at the top-left of `bounds`, x right, y **down**. DXF/DWG are
CAD's y-up, so the importer flips y about the drawing's own bounding box.
PDF/SVG are already y-down (that's what `pdftocairo -svg` renders), so those
paths are only scaled and shifted, never flipped. Output is capped at 200,000
total points across all entities — a plan past that cap is truncated rather
than rejected outright, the same "propose, never trust blindly" posture
`seating-vision.js` takes with a model's answer.

Units: DXF/DWG use the drawing's own `$INSUNITS` header variable. PDF paths
are in PDF points (`pdftocairo -svg` keeps 1 user-unit = 1 point). A bare
`.svg` upload has no such anchor, so it is assumed 96 DPI (the CSS/browser
default) — a real-world scale on an SVG is only as good as whoever exported it
kept that convention.

`ponytail:` the SVG/PDF path parser only walks `M/L/H/V/Z` exactly; curve
commands (`C/S/Q/T/A`) keep only their endpoint, so a curved wall renders as
a straight chord between its corners. Upgrade path: flatten with a fixed
tolerance if a real plan turns up with meaningfully curved partitions — most
floor plans don't have any. `CIRCLE`/`ARC`/block `INSERT`s in DXF are not
tessellated for the same reason: walls and room outlines are almost always
`LWPOLYLINE`/`LINE`, and a round column or furniture block is easy to add by
hand in the layer-mapping step.

## Running locally

No GCS needed for a smoke test — both the fetch and the write sides fall back
to plain file paths when the URL isn't `gs://`:

```bash
docker build -t venue-import ./jobs/venue-import

docker run --rm \
  -e SOURCE_URL=/data/sample.dxf \
  -e KIND=dxf \
  -e RESULT_PATH=/data/out.json \
  -v "$(pwd)/testdata:/data" \
  venue-import
cat testdata/out.json
```

Against real GCS, mount a service-account key and point `GOOGLE_APPLICATION_
CREDENTIALS` at it (the same ADC lookup `google-cloud-storage` always uses —
no code here reads that env var directly):

```bash
docker run --rm \
  -e SOURCE_URL=gs://evenclo-event-assets-dev/venue-sources/abc.dxf \
  -e KIND=dxf \
  -e RESULT_PATH=gs://evenclo-event-assets-dev/venue-imports/abc.json \
  -e GOOGLE_APPLICATION_CREDENTIALS=/creds/key.json \
  -v "$HOME/.config/gcloud/legacy_credentials/<you>/adc.json:/creds/key.json:ro" \
  venue-import
```

`python -m py_compile main.py` is a quick syntax check with no dependencies
installed at all.
