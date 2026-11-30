FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ARG VITE_HOSTED_CLINIC_ORIGIN
ENV VITE_API_BASE_URL=same-origin
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production SKIP_DOTENV=1
COPY --from=build /app/dist ./dist
COPY server ./server
COPY scripts ./scripts
COPY src/lib/demo-login.json src/lib/overview-paths.json ./src/lib/
RUN install -d -m 0700 -o node -g node /app/data
USER node
EXPOSE 3000
CMD ["node", "scripts/container.mjs"]
