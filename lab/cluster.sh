#!/usr/bin/env bash
# Lab cluster for recordings: kind, Kueue and 16 simulated GPUs on one node.
# Uses its own kubeconfig file, so the current kubectl context of the machine is never changed.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
NAME="${REWIND_CLUSTER:-rewind}"
KUEUE_VERSION="${KUEUE_VERSION:-v0.20.9}"
GPUS="${REWIND_GPUS:-16}"
export KUBECONFIG="${REWIND_KUBECONFIG:-$HERE/.kubeconfig}"

case "${1:-up}" in
  up)
    if ! kind get clusters 2>/dev/null | grep -qx "$NAME"; then
      kind create cluster --name "$NAME" --kubeconfig "$KUBECONFIG" --wait 120s
    fi
    node="$(kubectl get nodes -o jsonpath='{.items[0].metadata.name}')"
    # An extended resource written to the node status: the scheduler counts it, nothing consumes it.
    kubectl patch node "$node" --subresource=status --type=json \
      -p "[{\"op\":\"add\",\"path\":\"/status/capacity/nvidia.com~1gpu\",\"value\":\"$GPUS\"}]"
    kubectl apply --server-side -f "https://github.com/kubernetes-sigs/kueue/releases/download/$KUEUE_VERSION/manifests.yaml"
    kubectl -n kueue-system rollout status deploy/kueue-controller-manager --timeout=240s
    echo "Cluster $NAME is ready. KUBECONFIG=$KUBECONFIG"
    ;;
  down)
    kind delete cluster --name "$NAME" --kubeconfig "$KUBECONFIG"
    ;;
  *)
    echo "usage: $0 [up|down]" >&2; exit 2 ;;
esac
