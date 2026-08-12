FROM node:20-slim

# Chromium, for badge and abstract-book PDFs (badges.js#htmlToPdf).
#
# Debian's chromium rather than the copy Puppeteer downloads: apt resolves the
# thirty-odd shared libraries Chrome needs on slim, which is the part that is
# tedious to get right by hand, and the image carries one browser instead of two.
# PUPPETEER_SKIP_DOWNLOAD is what stops the second one arriving during npm install.
#
# fonts-noto-core is NOT optional. node:20-slim ships no fonts at all, so every
# badge whose design does not pick a Google family would render as tofu — and
# Arabic would render as tofu regardless, because the local fallback stack in
# renderElement resolves to nothing. The emoji font is a few MB and saves a
# support ticket about a blank square where a flag or a tick was.
ENV PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium \
      fonts-noto-core \
      fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
EXPOSE 8080
CMD ["node", "server.js"]
