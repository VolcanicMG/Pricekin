# Multi-stage build. Installs go through a pinned, checksum-verified depguard (H13).
FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS deps
ARG TARGETARCH
WORKDIR /app
# depguard v1.4.0 (github.com/VolcanicMG/depguard); sums from the release's SHA256SUMS. Bump version + both sums together.
RUN set -eu; \
  case "$TARGETARCH" in \
    amd64) sum=edc1cd19fd231cc4b51c4ab76ca95a7df09b98b5e56d2d94f7172e32a8776b1b ;; \
    arm64) sum=bd66c9e00a26e793c8bb4c66830924989d8866a1f4882b79081c87784256b335 ;; \
    *) echo "no pinned guard for arch '$TARGETARCH'" >&2; exit 1 ;; \
  esac; \
  node -e 'fetch(process.argv[1]).then(async (r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); require("fs").writeFileSync("/tmp/guard", Buffer.from(await r.arrayBuffer())); })' \
    "https://github.com/VolcanicMG/depguard/releases/download/v1.4.0/guard-linux-$TARGETARCH"; \
  echo "$sum  /tmp/guard" | sha256sum -c -; \
  install -m 0755 /tmp/guard /usr/local/bin/guard; rm /tmp/guard
# guard decisions (waivers, script approvals) ride along when present; the [s] globs match nothing otherwise.
COPY package.json package-lock.json .npmrc .guardrc .guard-ignore[s] .guard-approval[s] ./
# The slim image has no system CA store; guard (Go) gets Node's bundled roots instead.
# ponytail: guard's proxy caps each upstream fetch at 60s incl. body. One socket keeps the 35-43 MB next/swc
# tarballs under it (3 truncated swc, an optional dep npm then drops silently). Below ~0.8 MB/s it still fails
# until depguard streams without a total timeout.
RUN node -p 'require("tls").rootCertificates.join("\n")' > /tmp/ca.pem \
  && SSL_CERT_FILE=/tmp/ca.pem npm_config_maxsockets=1 guard ci \
  && rm /tmp/ca.pem

FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS run
WORKDIR /app
ENV NODE_ENV=production UV_THREADPOOL_SIZE=8
COPY --from=build /app ./
# Setup-token dir (src/lib/auth/setup.ts): must exist and belong to the non-root user.
RUN mkdir -p /run/pricekin && chown node:node /run/pricekin && chmod 700 /run/pricekin
USER node
EXPOSE 3000
# Compose sets its own commands per service; this is the Podstead single-container entrypoint (deploy/podstead/).
CMD ["bash", "deploy/podstead/start.sh"]
