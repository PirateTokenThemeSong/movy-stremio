# The addon has no runtime dependencies, so there is nothing to install:
# Bun runs the TypeScript sources directly.
FROM oven/bun:1-alpine
WORKDIR /app
ENV NODE_ENV=production \
    PORT=7000 \
    HOST=0.0.0.0 \
    MOVY_LOG=info
COPY package.json tsconfig.json index.ts ./
COPY src ./src
EXPOSE 7000
USER bun
CMD ["bun", "run", "index.ts"]
