FROM ollama/ollama:0.17.6 AS ollama
FROM mcr.microsoft.com/dotnet/sdk:11.0.101

ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git xz-utils libgomp1 libopenblas0 \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "$TARGETARCH" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) exit 1 ;; esac; \
    name="node-v26.13.1-linux-${arch}.tar.xz"; \
    curl --fail --silent --show-error --location "https://nodejs.org/dist/v26.13.1/${name}" -o "/tmp/${name}"; \
    curl --fail --silent --show-error --location https://nodejs.org/dist/v26.13.1/SHASUMS256.txt -o /tmp/SHASUMS256.txt; \
    cd /tmp; grep "  ${name}$" SHASUMS256.txt > CHECKSUM; \
    sha256sum --check CHECKSUM; \
    tar -xJf "$name" -C /usr/local --strip-components=1; \
    rm "$name" SHASUMS256.txt CHECKSUM
COPY --from=ollama /bin/ollama /usr/local/bin/ollama
COPY --from=ollama /usr/lib/ollama /usr/lib/ollama
RUN groupadd --gid 1001 vscode && useradd --uid 1001 --gid 1001 --create-home --shell /bin/bash vscode \
    && mkdir -p /home/vscode/.ollama/models /workspaces \
    && chown -R vscode:vscode /home/vscode /workspaces
ENV OLLAMA_HOST=127.0.0.1:11434 \
    OLLAMA_MODELS=/home/vscode/.ollama/models \
    OLLAMA_NO_CLOUD=1 \
    OLLAMA_CONTEXT_LENGTH=4096 \
    OLLAMA_NUM_PARALLEL=1 \
    OLLAMA_MAX_LOADED_MODELS=1 \
    OLLAMA_KEEP_ALIVE=2m
USER vscode
WORKDIR /workspaces
CMD ["sleep", "infinity"]
