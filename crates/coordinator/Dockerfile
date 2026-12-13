# syntax=docker/dockerfile:1
# Build from repository root:
#   docker build -f crates/coordinator/Dockerfile -t cat-mouse-coordinator .

FROM rust:1.89-slim-bookworm AS builder
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev ca-certificates && rm -rf /var/lib/apt/lists/*

COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY programs ./programs

RUN cargo build --release -p cat_mouse_coordinator

FROM debian:bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

COPY --from=builder /app/target/release/cat_mouse_coordinator /usr/local/bin/cat_mouse_coordinator

ENV HOST=0.0.0.0
ENV PORT=8787
ENV RUST_LOG=info

EXPOSE 8787
CMD ["cat_mouse_coordinator"]
