# MATS in a container, for a computer that is always on.
# Signing in with Google, ChatGPT or Claude is not possible in here: use an API
# key, or Ollama on the computer around it.

FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
COPY ui/package*.json ui/
RUN npm ci --no-audit --no-fund && npm --prefix ui ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json /app/tsconfig.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/src src
COPY --from=build /app/ui/dist ui/dist
COPY --from=build /app/TEAM.md ./
EXPOSE 3456
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://localhost:3456/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "--import", "tsx", "src/index.ts"]
