# GPU queue, rewind

A flight recorder and a what-if view for GPU queues managed by [Kueue](https://kueue.sigs.k8s.io/).

A team borrows four idle GPUs. Later the owner wants them back, and Kueue evicts the borrower. This tool shows
that day on a time line, says what it cost in hours and in money, and estimates how the same day would have
ended under another rule.

| Mode | Question | Data | Needs a cluster |
|---|---|---|---|
| Learn | How do quota, borrowing and reclaim behave? | Three hand-written scenarios | No |
| Replay | What happened on our cluster, and why did this job wait? | A recording captured with `rewind capture` | Read access, once |
| What-if | How would that day have ended with another rule? | The same recording | No |

Status: version 0.2. Replay and what-if work from a file. There is no in-cluster component yet, see
`docs/ROADMAP.md`. It never writes to a cluster.

## Try it

```bash
npm start        # serves the folder on http://localhost:8080
npm test         # node --test, no dependencies
```

Open the page and pick a scenario, or **Lab recording** (`#lab`), or **Open a recording** to load your own
file. A file you open stays in the browser tab; the page has no backend.

## Record a day on your cluster

Needs Node 20 or newer and `kubectl` with read access to Kueue objects.

```bash
node bin/rewind.js capture -o day.json            # current kubectl context
node bin/rewind.js capture --context prod --since 2026-01-31T08:00:00Z --hash-names -o day.json
node bin/rewind.js report day.json --reclaim off  # what if owners had waited for borrowers
```

`capture` runs `kubectl get` on ClusterQueues, LocalQueues, Workloads, Cohorts and the events of Workloads.
Nothing is installed and nothing is written. `docs/capture-rbac.yaml` lists the rights verb by verb.

What goes into the file: queue names, quotas, borrowing limits, the reclaim rule, and per workload its queue,
priority, GPU count and the times it was created, admitted, evicted and finished. No pod specs, images,
environment or logs. `--hash-names` replaces queue, namespace and workload names with codes.

`report` prints what happened next to what the model estimates, for a terminal or a pull request comment
(`--json` for scripts):

```text
Lab day: kind, Kueue v0.20.9, 16 simulated GPUs: 5 tickets, 16 GPUs of quota, 4 queue(s)
Window 2026-11-30T12:55:41.000Z to 2026-11-30T13:09:20.000Z, one step = 30 s
Rules for the what-if column: reclaim off, borrowing recorded

Fidelity: the model reproduces 100% of the recording under the recorded rules.

                                      recorded  what-if
Ticket-hours waited                       0.07     0.07
Evictions                                    1        0
GPU-hours thrown away                     0.40        0
That work cost, EUR at 2.5/GPU-h             1        0
GPU-hours idle while a ticket waited      0.32     0.12
Tickets not finished                         0        0

Waited, recorded: v-2 4 min
Waited, what-if:  v-2 1 min, r-1 3 min
```

## How far to trust the what-if

The left column is the recording: what Kueue did. The right column is a simplified model, not Kueue.
Before it estimates anything, the model replays the recorded day under the recorded rules and reports how
much of it it reproduces (the fidelity score). Features found in the recording that the model does not cover
are listed by name, and the estimate is then marked as rough.

On the lab recording in this repository (five jobs, one preemption, Kueue v0.20.9) the model reproduces 100%
of the ticket-steps, with the same eviction and the same finish times. That is one small day on a lab, not
evidence for a busy production cluster. A high score is not trusted on its own: when the model's evictions,
thrown-away GPU-hours or unfinished tickets differ from the recording, the estimate is marked as rough too.

What the model does:

- Time is cut into steps (an hour in the lessons; a recording brings its own step length).
- Each queue has a nominal quota and may borrow idle quota of the cohort up to its borrowing limit.
- Requests that fit inside a queue's own quota are served first. With reclaim `Any` they evict borrowers,
  lowest priority first, then the latest admitted; with `LowerPriority` only lower-priority borrowers.
- An evicted job goes back to the queue and restarts from zero. Jobs with checkpoints lose less.
- A request that does not fit does not block smaller requests behind it.

What it does not model, and names when it sees it: more than one flavor per resource, `lendingLimit`,
preemption inside a queue, `borrowWithinCohort`, fair sharing, admission checks, StrictFIFO, hierarchical
cohorts, partial admission, and evictions for other reasons than preemption. One cohort per recording, at
most 4,096 GPUs of quota and 2,000 workloads per file.

Limits of a capture: a Workload keeps only its latest admission and eviction in its conditions. The full
history comes from events, which a cluster keeps for about an hour by default. After that, `capture` rebuilds
the first start of a once-evicted job from its past execution time and marks jobs evicted more than once as
partial. Workloads that were already deleted are not in the recording.

## The lab

`lab/cluster.sh` creates a kind cluster with Kueue and 16 simulated GPUs, with its own kubeconfig file so the
current kubectl context of the machine is not touched. `lab/day.sh` runs the tickets of scenario 01 as real
Jobs, one model hour compressed to 30 seconds. `recordings/lab-reclaim.json` is the capture of that run.

```bash
lab/cluster.sh up
lab/day.sh 30
KUBECONFIG=lab/.kubeconfig node bin/rewind.js capture --tick 30 -o recordings/lab-reclaim.json
lab/cluster.sh down
```

Halvard Motors, its teams and its tickets are fictional. The default rate is an example, not a market price.

## Layout

| File | Role |
|---|---|
| `src/recording.js` | The recording format (v1) and its validation |
| `src/capture.js` | Kueue objects in, recording out (pure) |
| `src/replay.js` | Recording in, time line out |
| `src/sim.js` | The model: pure functions, same input gives the same time line |
| `src/whatif.js` | Model on the tickets of a recording, fidelity score |
| `src/report.js` | The what-if answer as text and as data |
| `src/modes.js`, `src/view.js`, `src/app.js` | The page: what to show, how to draw it, wiring |
| `src/scenario.js` | The lessons (data only) |
| `bin/rewind.js` | Command line: `capture`, `report`, `check` |
| `lab/` | kind cluster with Kueue and simulated GPUs, and one scripted day |
| `tests/` | Tests, including fixtures taken from a real Kueue cluster |

## License

MIT, see `LICENSE`.
