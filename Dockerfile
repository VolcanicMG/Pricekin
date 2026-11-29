# Placeholder multi-stage build; platform + lead harden it (non-root fs, model vendoring, guard approvals).
# guard must be available in the build stage (TODO: pinned guard release + checksum, H13).
FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc .guardrc ./
RUN guard ci

FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS run
WORKDIR /app
ENV NODE_ENV=production UV_THREADPOOL_SIZE=8
COPY --from=build /app ./
USER node
EXPOSE 3000
CMD ["npm", "start"]
