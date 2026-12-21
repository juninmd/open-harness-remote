#!/bin/sh
set -eu

token_file=/var/run/secrets/kubernetes.io/serviceaccount/token
ca_file=/var/run/secrets/kubernetes.io/serviceaccount/ca.crt
if [ -r "$token_file" ] && [ -r "$ca_file" ]; then
  : "${KUBERNETES_SERVICE_HOST:?Kubernetes service host is missing}"
  api_port=${KUBERNETES_SERVICE_PORT_HTTPS:-443}
  cat > /tmp/harness-kubeconfig <<EOF
apiVersion: v1
kind: Config
clusters:
  - name: cluster
    cluster:
      server: https://${KUBERNETES_SERVICE_HOST}:${api_port}
      certificate-authority: ${ca_file}
users:
  - name: harness-manager
    user:
      token: $(cat "$token_file")
contexts:
  - name: harness-manager
    context:
      cluster: cluster
      user: harness-manager
current-context: harness-manager
EOF
  chmod 0600 /tmp/harness-kubeconfig
  export KUBECONFIG=/tmp/harness-kubeconfig
fi

exec bun run start
