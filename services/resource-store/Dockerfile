FROM node:22-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --maxsockets=6
COPY web/ ./
RUN npm run build

FROM golang:1.25-alpine AS builder
WORKDIR /src
COPY go.mod main.go ./
COPY internal ./internal
COPY --from=web /src/internal/web/static/ ./internal/web/static/
RUN CGO_ENABLED=0 go build -buildvcs=false -trimpath -ldflags="-s -w" -o /resource-store .

FROM scratch
COPY --from=builder /resource-store /resource-store
USER 1000:1000
EXPOSE 8090
ENTRYPOINT ["/resource-store"]
CMD ["serve","-listen",":8090","-data","/data"]
