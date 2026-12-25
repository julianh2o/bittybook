# Multi-stage build for optimized production image

# Stage 1: Build the application
FROM node:20-slim AS builder

# Install OpenSSL for Prisma
RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy package files, plus the Prisma schema/config that the postinstall `prisma generate` needs
COPY package.json yarn.lock .yarnrc ./
COPY prisma ./prisma
COPY prisma.config.ts ./
ENV DATABASE_URL="file:./data/db.db"

# Install dependencies
RUN yarn install --frozen-lockfile

# Copy source code
COPY . .
RUN npx prisma generate

# Build the server first (compile TypeScript to JavaScript -> build/, copies src/config too)
RUN yarn build:server

# Build the frontend (outputs to build/public/)
RUN yarn build

# Stage 2: Production image
FROM node:20-slim

# Build arguments for version and metadata
ARG VERSION=unknown
ARG BUILD_DATE
ARG VCS_REF

# OCI standard labels
LABEL org.opencontainers.image.title="bittybook"
LABEL org.opencontainers.image.description="Drill-down ebook summaries: upload an EPUB, open the summary all the way down to the original text"
LABEL org.opencontainers.image.version="${VERSION}"
LABEL org.opencontainers.image.created="${BUILD_DATE}"
LABEL org.opencontainers.image.revision="${VCS_REF}"
LABEL org.opencontainers.image.authors="Julian Hartline <https://www.julianhartline.com>"
LABEL org.opencontainers.image.url="https://hub.docker.com/repository/docker/julianh2o/bittybook"
LABEL org.opencontainers.image.source="https://github.com/julianh2o/bittybook"

# Install OpenSSL for Prisma
RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy package files
COPY package.json yarn.lock .yarnrc ./

# Default DATABASE_URL (prisma.config.ts needs it at install time too)
ENV DATABASE_URL="file:./data/db.db"

# Prisma schema/config/migrations first: postinstall runs `prisma generate`, and the
# prisma CLI is a runtime dependency because the container runs `prisma migrate deploy` on start
COPY prisma ./prisma
COPY prisma.config.ts ./

# Install production dependencies only
RUN yarn install --frozen-lockfile --production && \
    yarn cache clean

# Copy generated Prisma Client from builder stage
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma

# Compiled server + frontend (public/) + config
COPY --from=builder /app/build ./build

# Data volume: SQLite DB, search index, uploaded EPUBs and covers
RUN mkdir -p data
ENV BITTYBOOK_DATA_DIR=/app/data

# Expose the port (defaults to 2999 but can be overridden with PORT env var)
EXPOSE 2999

# Set NODE_ENV to production
ENV NODE_ENV=production

# Store version info
ENV APP_VERSION="${VERSION}"

# Start the server (run migrations first)
CMD ["sh", "-c", "npx --no-install prisma migrate deploy && NODE_ENV=production node build/index.js"]
