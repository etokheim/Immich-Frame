FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY . .
RUN npm ci && npm run build && npm prune --omit=dev \
    && test -f apps/server/dist/server.mjs && test -f apps/kiosk/dist/index.html && test -f apps/admin/dist/index.html \
    && mkdir -p apps/admin/dist

# Static ffmpeg for live photo clips (decision 0022): one ~150 MB file, where Debian's package pulls in several hundred MB
# of libraries. Built with libx264/libx265, so the binary is GPL v3 or later; see docs/deployment.md.
FROM mwader/static-ffmpeg:9.1-1@sha256:52d9dd0ea1d6521e6205634f27bb187860b1c5a4bb8f7f1279aded27184ae138 AS ffmpeg

FROM node:24-bookworm-slim AS runtime
ARG BUILD_ID
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/data BUILD_ID=${BUILD_ID}
COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg
# Fail the build, not the wall, if a new pin cannot read iPhone clips or write H.264.
RUN ffmpeg -hide_banner -decoders | grep -q ' hevc ' && ffmpeg -hide_banner -encoders | grep -q ' libx264 '
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/kiosk/dist ./apps/kiosk/dist
COPY --from=build /app/apps/admin/dist ./apps/admin/dist
RUN install -d -m 0700 -o node -g node /data
USER node
EXPOSE 3000
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health').then(r => { if (!r.ok) process.exitCode = 1; }).catch(() => { process.exitCode = 1; });"]
CMD ["node", "apps/server/dist/server.mjs"]
