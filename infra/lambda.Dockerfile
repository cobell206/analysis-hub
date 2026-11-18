# syntax=docker/dockerfile:1
# The hosted service's image, for AWS Lambda: the app's own image (../Dockerfile) less the Docker client (no CFD check
# in Lambda) and with the AWS Lambda Web Adapter, an extension that hands each Lambda request to the Express server
# as plain HTTP, so the server is the one that runs on a laptop. Built from the repository root:
#   docker build -f infra/lambda.Dockerfile .
# (infra/lib/api-stack.js builds and pushes it on deploy).

# ---- build the front end (the site itself is served from S3; this keeps the image able to serve it alone) ----
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY src ./src
RUN npm run build

# ---- run ----
FROM node:24-alpine
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:1.1.0 /lambda-adapter /opt/extensions/lambda-adapter
# the adapter forwards to PORT and waits for the health route; Lambda's only writable directory is /tmp
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 AWS_LWA_READINESS_CHECK_PATH=/api/health DATA_DIR=/tmp
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js ./
COPY server ./server
COPY src/lib ./src/lib
COPY src/engine ./src/engine
COPY --from=build /app/dist ./dist
CMD ["node", "server.js"]
