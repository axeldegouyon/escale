# syntax=docker/dockerfile:1

# Build stage: a static binary without cgo. The image tracks the latest Go
# 1.27 patch release, so the standard library compiled in gets its fixes.
FROM golang:1.27-alpine AS build
WORKDIR /src

COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download

COPY . .
ARG VERSION=dev
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /out/escale ./cmd/escale

# Runtime stage: distroless, with no shell or package manager, running as a
# non-root user. It includes the CA certificates for outbound TLS.
FROM gcr.io/distroless/static-debian13:nonroot
COPY --from=build /out/escale /usr/local/bin/escale
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/escale"]
