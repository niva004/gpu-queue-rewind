# Roadmap: from a teaching page to a tool you can run on a cluster

Status, 2026-11-30: phases 1 and 2 are built and tested on a lab cluster (version 0.2). Phase 0 is only
partly done, see the note under the phase table. Phases 3 to 5 are plans.

## What the product is

GPU Queue Rewind is a flight recorder and a what-if view for GPU queues managed by Kueue.

| Mode | Question it answers | Data | Needs a cluster |
|---|---|---|---|
| Learn | How do quota, borrowing and reclaim behave? | Hand-written scenarios | No |
| Replay | What happened on our cluster yesterday, and why did this job wait? | A recording of real Kueue objects | Read access |
| What-if | What would that day have looked like with another quota or reclaim rule, in hours and in money? | The same recording | No |

All three modes read one file format, the **recording**. A lesson is a recording somebody wrote by hand; a
replay is a recording captured from a cluster. That is what keeps education and production in one product.

What it is not: a scheduler, a replacement for Kueue or KueueViz, or a billing system. It never writes to
the cluster.

## Where it sits next to existing tools

- KueueViz shows the live state of queues and workloads. Rewind adds the time axis, cost and what-if.
- The Headlamp Kueue plugin explains why one workload is pending now. Rewind shows the whole day around it.
- Grafana dashboards on Kueue metrics show trends. Rewind shows individual jobs and decisions.

These three statements come from a web search on 2026-11-30, not from running the tools. Checking them
against the current releases is the open part of phase 0.

## Architecture

```
            capture (CLI, one shot)            recorder (in cluster, continuous)
kubeconfig ───────────────┐                     ┌─────────────── watch, read-only
                          ▼                     ▼
                     recording (JSON, versioned schema)
                          │
          ┌───────────────┼────────────────┐
          ▼               ▼                ▼
        Learn           Replay          What-if   ── report (hours, GPU-hours, EUR)
     (static page)   (same page)    (model + fidelity score)
```

- **Recording.** Versioned JSON schema: cluster queues, cohorts, flavors, quotas, and per workload the queue,
  priority, GPU request and the timed transitions (created, quota reserved, admitted, evicted with reason,
  finished). No pod specs, no environment, no images, no logs. Optional name hashing for sharing.
- **Capture CLI** (`rewind capture`). Reads Kueue objects with the user's kubeconfig and writes a recording.
  Nothing is installed in the cluster. Limit: a Workload keeps only its latest condition transitions, so
  repeated evictions before the capture are partly lost. Phase 1 measures how much.
- **Recorder.** One small Deployment that watches Kueue objects and appends transitions to a store on a
  volume. Full history, configurable retention, export to a recording. Go with client-go informers, because
  the Kueue API types and the test tooling are Go.
- **Page.** The existing static page, extended to open a recording from a file or from the recorder's
  read-only API. Learn mode keeps working from a static host with no backend.
- **What-if engine.** The existing model, extended rule by rule. Every what-if result carries a **fidelity
  score**: the model first replays the recorded day with the recorded rules and reports how much of the real
  history it reproduces. A low score is shown before the estimate, and unsupported Kueue features found in
  the recording are listed by name.

## What "production ready" means here

1. Read-only RBAC, listed in the docs verb by verb. No secrets, no cluster writes, no telemetry.
2. Container runs as non-root on a distroless base; image signed; SBOM published with each release.
3. Helm chart with resource limits, probes, a NetworkPolicy and no Ingress by default (port-forward first).
4. Health and metrics endpoints for the recorder itself.
5. End-to-end tests on kind with Kueue and simulated GPUs in CI, against the supported Kueue versions.
6. Versioned recording schema with a migration test for every schema change.
7. Documented limits of the model and a fidelity score on every what-if result.
8. Bounded storage: retention and size limits, tested for a cluster with thousands of workloads.

## Phases

| Phase | Result | Done when |
|---|---|---|
| 0. Check | Overlap with KueueViz, Headlamp and Grafana confirmed or the scope changed; Workload status fields read from a real cluster | A short decision note in this file |
| 1. Replay from a file | Recording schema v1, `rewind capture`, the page opens a recording | A real day from a kind cluster with Kueue and simulated GPUs is replayed and matches `kubectl` output |
| 2. What-if with fidelity | Model reads quotas and rules from the recording; fidelity score; cost report | The model reproduces the recorded lab day above an agreed threshold, and the report states what it cannot model |
| 3. Recorder | In-cluster recorder, Helm chart, read-only API | Seven days of continuous recording on the lab cluster, storage inside its limit |
| 4. Release 1.0 | Signed image, SBOM, security review, docs, version matrix | A stranger installs it from the README in a fresh cluster without help |
| 5. Lessons and pull requests | Lesson library built from recordings; a CI check that comments on a quota-change pull request with the what-if result | A pull request that changes a ClusterQueue gets a comment with hours and cost |

Minimum that is worth presenting: phases 1 and 2. Phase 3 onward makes it installable.

### Where the phases stand

- **Phase 0, partly done.** Read from a real cluster (Kueue v0.20.9): a Workload keeps only its latest
  admission and eviction in `status.conditions`; `status.schedulingStats.evictions` counts evictions and
  `status.accumulatedPastExecutionTimeSeconds` keeps the run time lost so far; Workload events carry every
  admission and eviction with the UID of the preempting workload, for as long as the cluster keeps events.
  Not done: running KueueViz and the Headlamp plugin side by side to confirm the overlap.
- **Phase 1, done.** Recording format v1, `rewind capture`, the page opens a recording.
  Checked on the lab: five Jobs on kind with Kueue v0.20.9 and 16 simulated GPUs, one preemption. Finish
  times in the recording equal `completionTime` of the Jobs, and both admissions of the preempted job equal
  the creation times of its two pods. Capture also ran with only the rights in `docs/capture-rbac.yaml`.
- **Phase 2, done for the lab day.** Per-queue borrowing limit and reclaim rule read from the recording,
  fidelity score, `rewind report`. The model reproduces the lab day at 100% of ticket-steps, with
  the same eviction; with reclaim switched off it shows no eviction and the owner waiting three minutes.
  Open: the threshold (90%) is a first guess, and one lab day with five jobs is not evidence for a
  production cluster. The next check is a recording with priorities, several evictions and a busy queue.

## Risks

| Risk | Answer |
|---|---|
| The model disagrees with real Kueue | Fidelity score on every result; unsupported features named; later option to replay on real Kueue in a test cluster |
| Kueue API changes between versions | Version matrix in CI; recording schema independent of the Kueue API version |
| An existing tool already covers this | Phase 0 before code; if covered, contribute there instead |
| Recordings leak job or team names | Name hashing on export; no pod-level data captured at all |
| Scope larger than the time available | Phases 1 and 2 need no in-cluster component and no Go |
