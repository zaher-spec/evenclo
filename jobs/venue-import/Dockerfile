# jobs/venue-import/Dockerfile — Venue Maps 2.0 plan-import job.
#
# GPL tools run as separate OS processes (dwg2dxf, pdftocairo), never linked
# into this Python process. See README.md for why that is the whole license
# story here. NO MuPDF / PyMuPDF anywhere in this image (AGPL) — do not add it
# even as a "quick" PDF reader.

# Debian packages no LibreDWG in any release (checked 2026-11-16), so
# dwg2dxf is built from a pinned GNU release tarball. Same Debian release as
# python:3.12-slim (trixie) so the binary's glibc matches; static, so nothing
# else has to be copied across.
FROM debian:trixie-slim AS libredwg
ARG LIBREDWG=0.13.3
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl xz-utils pkg-config \
    && curl -fsSL https://ftp.gnu.org/gnu/libredwg/libredwg-${LIBREDWG}.tar.xz | tar -xJ -C /tmp \
    && cd /tmp/libredwg-${LIBREDWG} \
    # GCC 14 flags a false alloc-size warning in 0.13.3, and the release builds with -Werror.
    && ./configure --disable-shared --enable-static --disable-bindings --disable-python --disable-docs --disable-werror \
         CFLAGS="-O2 -Wno-error" \
    && make -j"$(nproc)" -C src && make -j"$(nproc)" -C programs dwg2dxf \
    && install -m 755 programs/dwg2dxf /usr/local/bin/dwg2dxf \
    && /usr/local/bin/dwg2dxf --version

FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      poppler-utils \
    && rm -rf /var/lib/apt/lists/*
COPY --from=libredwg /usr/local/bin/dwg2dxf /usr/local/bin/dwg2dxf

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py .

ENTRYPOINT ["python", "main.py"]
