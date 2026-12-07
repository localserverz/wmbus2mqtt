# Build from the repository root:
#   docker build -f docker/Dockerfile -t wmbus2mqtt:local .
ARG WMBUSMETERS_VERSION=3.1.1

# Official wmbusmeters image; its Alpine release must match the node base below.
FROM wmbusmeters/wmbusmeters:release-${WMBUSMETERS_VERSION} AS wmbusmeters

FROM node:22-alpine3.24 AS build
RUN apk add --no-cache libxml2 librtlsdr libusb libstdc++
COPY --from=wmbusmeters /wmbusmeters/wmbusmeters /usr/bin/wmbusmeters
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts vitest.config.ts ./
COPY src src
COPY ui ui
COPY test test
RUN npm run typecheck && npm test && npm run build && npm prune --omit=dev

FROM node:22-alpine3.24
ARG WMBUSMETERS_VERSION
RUN apk add --no-cache libxml2 librtlsdr libusb libstdc++ tini
COPY --from=wmbusmeters /wmbusmeters/wmbusmeters /usr/bin/wmbusmeters
ADD --chmod=644 https://raw.githubusercontent.com/wmbusmeters/wmbusmeters/${WMBUSMETERS_VERSION}/LICENSE /usr/share/licenses/wmbusmeters/LICENSE
COPY docker/NOTICE /usr/share/licenses/wmbusmeters/NOTICE
COPY LICENSE /usr/share/licenses/wmbus2mqtt/LICENSE
WORKDIR /app
COPY --from=build /src/package.json ./
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/dist ./dist
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV NODE_ENV=production WMBUS2MQTT_DATA=/app/data
VOLUME /app/data
EXPOSE 8080
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
