FROM rust:1.100-bookworm AS builder
WORKDIR /workspace
RUN apt-get update && apt-get install -y --no-install-recommends cmake clang perl pkg-config build-essential && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY tests ./tests
COPY docs ./docs
COPY deploy ./deploy
COPY LICENSE-APACHE LICENSE-MIT THIRD_PARTY_NOTICES.md ./
RUN cargo build --locked --release --features pkcs11-hsm --bin wayones-custody-signer

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libgcc-s1 && rm -rf /var/lib/apt/lists/* && useradd --system --uid 10001 --create-home wayones
COPY --from=builder /workspace/target/release/wayones-custody-signer /usr/local/bin/wayones-custody-signer
RUN mkdir -p /data/shares /data/state && chown -R wayones:wayones /data
USER wayones
ENV CUSTODY_PEER_LISTEN=0.0.0.0:8080
EXPOSE 8080
CMD ["wayones-custody-signer", "peer"]

