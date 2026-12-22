FROM oven/bun:1.4.5 AS bun

# Agents install packages and build inside their own disposable pod, so this image keeps root.
FROM ubuntu:24.04

ARG TARGETARCH
ARG OPENCODE_VERSION=2.4.5
ARG PLAYWRIGHT_MCP_VERSION=0.0.86
ARG PLAYWRIGHT_VERSION=1.66.0-alpha-2026-11-18
ARG GITLEAKS_VERSION=v8.30.1

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    HARNESS_REQUIRE_GITLEAKS=1 \
    RUSTUP_HOME=/opt/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/go/bin:/usr/local/cargo/bin:/usr/local/bin:/usr/bin:/bin

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl git jq python3 python3-pip python3-venv build-essential pkg-config libssl-dev gnupg tar unzip; \
    mkdir -p /usr/share/keyrings; \
    curl -fsSL https://packages.cloud.google.com/apt/doc/apt-key.gpg | gpg --dearmor -o /usr/share/keyrings/cloud.google.gpg; \
    echo "deb [signed-by=/usr/share/keyrings/cloud.google.gpg] https://packages.cloud.google.com/apt cloud-sdk main" > /etc/apt/sources.list.d/google-cloud-sdk.list; \
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /usr/share/keyrings/nodesource.gpg; \
    echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends google-cloud-cli nodejs; \
    rm -rf /var/lib/apt/lists/*

COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun

RUN set -eux; \
    case "${TARGETARCH}" in amd64) OPENARCH=x64; GOARCH=amd64 ;; arm64) OPENARCH=arm64; GOARCH=arm64 ;; *) echo "Unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; esac; \
    curl -fsSLo "/tmp/opencode-linux-${OPENARCH}.tar.gz" "https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}/opencode-linux-${OPENARCH}.tar.gz"; \
    curl -fsSLo /tmp/opencode-SHA256SUMS "https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}/SHA256SUMS"; \
    cd /tmp; grep "opencode-linux-${OPENARCH}.tar.gz$" opencode-SHA256SUMS | sha256sum -c -; \
    tar -xzf "opencode-linux-${OPENARCH}.tar.gz" -C /usr/local/bin opencode; chmod 755 /usr/local/bin/opencode; \
    GO_VERSION="$(curl -fsSL 'https://go.dev/dl/?mode=json' | jq -r '.[0].version')"; \
    curl -fsSLo /tmp/go.tar.gz "https://go.dev/dl/${GO_VERSION}.linux-${GOARCH}.tar.gz"; \
    tar -xzf /tmp/go.tar.gz -C /usr/local; \
    YQ_VERSION="$(curl -fsSL https://api.github.com/repos/mikefarah/yq/releases/latest | jq -r '.tag_name')"; \
    curl -fsSLo /usr/local/bin/yq "https://github.com/mikefarah/yq/releases/download/${YQ_VERSION}/yq_linux_${TARGETARCH}"; chmod 755 /usr/local/bin/yq; \
    KUBECTL_VERSION="$(curl -fsSL https://dl.k8s.io/release/stable.txt)"; \
    curl -fsSLo /usr/local/bin/kubectl "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${TARGETARCH}/kubectl"; chmod 755 /usr/local/bin/kubectl; \
    HELM_VERSION="$(curl -fsSL https://api.github.com/repos/helm/helm/releases/latest | jq -r '.tag_name' | sed 's/^v//')"; \
    curl -fsSLo /tmp/helm.tar.gz "https://get.helm.sh/helm-v${HELM_VERSION}-linux-${TARGETARCH}.tar.gz"; \
    tar -xzf /tmp/helm.tar.gz -C /tmp; install -m 755 "/tmp/linux-${TARGETARCH}/helm" /usr/local/bin/helm; \
    pip3 install --break-system-packages uv; \
    curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable; \
    rustup component add rust-analyzer; \
    npm install --global "@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}" pyright typescript@5.9.3 typescript-language-server; \
    test -f "$(npm root -g)/typescript/lib/tsserver.js"; \
    npx --yes "playwright@${PLAYWRIGHT_VERSION}" install --with-deps chromium; \
    GOBIN=/usr/local/bin go install golang.org/x/tools/gopls@latest; \
    GOBIN=/usr/local/bin go install "github.com/zricethezav/gitleaks/v8@${GITLEAKS_VERSION}"; \
    go clean -cache -modcache; \
    opencode --version; bun --version; node --version; npm --version; npx --version; \
    python3 --version; uv --version; go version; rustc --version; cargo --version; rust-analyzer --version; \
    jq --version; yq --version; kubectl version --client; helm version; gcloud --version; \
    gitleaks version; playwright-mcp --help >/dev/null; pyright --version; typescript-language-server --version; gopls version; \
    rm -rf /tmp/* /root/.npm /root/.cache /root/.cargo/registry /root/go /var/lib/apt/lists/*

WORKDIR /opt/harness
COPY src/server/conversation-proxy.ts ./src/server/conversation-proxy.ts
COPY src/server/utils/secret-redactor.ts ./src/server/utils/secret-redactor.ts
COPY src/server/validation.ts ./src/server/validation.ts
COPY prototypes/opencode/conversation-proxy.ts ./prototypes/opencode/conversation-proxy.ts
COPY deploy/harness-mcp.ts ./harness-mcp.ts
COPY deploy/validate-workspace.ts ./deploy/validate-workspace.ts
COPY deploy/git-hooks ./git-hooks
RUN chmod 0755 /opt/harness/git-hooks/*
