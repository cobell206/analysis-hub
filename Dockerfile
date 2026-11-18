# syntax=docker/dockerfile:1
# Heat sink designer: the React app built by Vite, served with /api and /mcp by Express. The solvers are the same pure
# modules the browser runs (src/engine, src/lib). The CFD check starts OpenFOAM in a container of its own through the
# host's Docker (the client is installed here; docker-compose.yml mounts the socket), against the image and volume
# built on the host first (cfd/openfoam/README.md), with the cases on the analysis-cfd-runs volume (server/cfd/run.js).
# What outlives a restart (projects, finished CFD checks and optimizations) is the database folder in /data (the
# analysis-data volume; server/pg.js).

# ---- build the front end ----
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY src ./src
RUN npm run build

# ---- run ----
FROM node:24-alpine
RUN apk add --no-cache docker-cli
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3100 CFD_RUNS_VOLUME=analysis-cfd-runs DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js ./
COPY server ./server
COPY src/lib ./src/lib
COPY src/engine ./src/engine
COPY --from=build /app/dist ./dist
# the CFD cases and the database (each volume takes its directory's owner when it is first made)
RUN mkdir -p cfd/runs /data && chown node:node cfd/runs /data
USER node
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.js"]
