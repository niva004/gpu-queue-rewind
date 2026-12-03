#!/usr/bin/env bash
# One compressed day on the lab cluster: the tickets of scenario 01, one model hour = UNIT seconds.
# usage: lab/day.sh [UNIT seconds, default 30]
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
export KUBECONFIG="${REWIND_KUBECONFIG:-$HERE/.kubeconfig}"
UNIT="${1:-30}"
NS=gpu-desk

submit() { # name team gpus hours
  kubectl apply -f - <<YAML
apiVersion: batch/v1
kind: Job
metadata:
  name: $1
  namespace: $NS
  labels: { kueue.x-k8s.io/queue-name: $2 }
spec:
  suspend: true
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      terminationGracePeriodSeconds: 0
      containers:
        - name: work
          image: busybox:1.36
          command: ["sleep", "$(( $4 * UNIT ))"]
          resources:
            limits: { "nvidia.com/gpu": $3 }
YAML
}

kubectl apply -f "$HERE/queues.yaml"
kubectl -n "$NS" delete jobs --all --wait=true >/dev/null 2>&1 || true

submit s-1 simulation 4 24
submit p-1 speech 4 24
submit v-1 vision 1 3
sleep "$UNIT"
submit v-2 vision 8 12
sleep "$(( 8 * UNIT ))"
submit r-1 robotics 4 6
echo "All tickets submitted. The day ends about $(( 19 * UNIT )) seconds from now."
