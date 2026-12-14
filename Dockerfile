# syntax=docker/dockerfile:1
# Stage 22: the Thendral Tasks image. Build from the repository root: docker build -t tt-api:local .

# 1. Build the React frontend
FROM node:20.18-alpine AS frontend
WORKDIR /src/frontend
COPY app/frontend/package.json app/frontend/package-lock.json ./
RUN npm ci
COPY app/frontend/ ./
RUN npm run build

# 2. Install only the API's production dependencies
FROM node:20.18-alpine AS api-deps
WORKDIR /src/api
COPY app/api/package.json app/api/package-lock.json ./
RUN npm ci --omit=dev

# 3. The image that runs
FROM node:20.18-alpine
ENV NODE_ENV=production PORT=3000 FRONTEND_DIR=/app/frontend
WORKDIR /app/api
COPY --from=api-deps /src/api/node_modules ./node_modules
COPY app/api/package.json app/api/server.js ./
COPY --from=frontend /src/frontend/dist /app/frontend
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:3000/api/health || exit 1
CMD ["node", "server.js"]
