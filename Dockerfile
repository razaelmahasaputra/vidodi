FROM node:24-alpine AS builder
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY --from=builder /src/dist ./dist
ENV PORT=10000
EXPOSE 10000
CMD ["node", "dist/main.js", "-api"]
