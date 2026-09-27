# jobs/venue-import/Dockerfile — Venue Maps 2.0 plan-import job.
#
# GPL tools run as separate OS processes (dwg2dxf, pdftocairo), never linked
# into this Python process. See README.md for why that is the whole license
# story here. NO MuPDF / PyMuPDF anywhere in this image (AGPL) — do not add it
# even as a "quick" PDF reader.
FROM python:3.12-slim

# UNVERIFIED: libredwg-tools (which ships dwg2dxf) has been in Debian's repos
# since bullseye, but this could not be confirmed against whatever release
# python:3.12-slim currently pins without a registry build, which this change
# deliberately does not run. If this `apt-get install` 404s on
# libredwg-tools, build LibreDWG from source instead — README.md has the
# recipe — rather than reaching for a MuPDF-based converter.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libredwg-tools \
      poppler-utils \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py .

ENTRYPOINT ["python", "main.py"]
