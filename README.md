# GPU queue, rewind

A team borrows four idle GPUs. Six hours later the owner wants them back. Who pays?

One page, no build step. Drag the time line across a day on a shared 16-GPU cluster, then change one rule and
see the same day end differently:

- **When the owner asks for its quota:** take it back now (the borrower is evicted) or wait for the borrower.
- **Borrowing limit:** how many GPUs a team may use above its own quota (0, 4 or 8).
- **Your rate:** EUR per GPU-hour, to turn thrown-away work into money.

You can also add your own tickets.

Three scenarios so far: the owner wants its GPUs back (`#reclaim`), idle GPUs with a waiting ticket (`#idle`),
and a request one GPU over the ceiling (`#ceiling`).

## What the model is, and what it is not

This is a simplified model of [Kueue](https://kueue.sigs.k8s.io/) cohort borrowing and reclaim. It is not Kueue
and it does not talk to a cluster.

- One tick is one hour.
- Each team has a nominal quota and may borrow idle quota of other teams up to the borrowing limit.
- Requests that fit inside a team's own quota are served first; with reclaim on they evict borrowers
  (lowest priority first, then the latest admitted).
- An evicted job goes back to the queue and restarts from zero. Jobs with checkpoints lose less.
- A request that does not fit does not block smaller requests behind it.

Halvard Motors, its teams and its tickets are fictional. The default rate is an example, not a market price.

## Run it

```bash
npm start        # serves the folder on http://localhost:8080
npm test         # node --test, no dependencies
```

Any static host works (for example GitHub Pages from the repository root).

## Layout

| File | Role |
|---|---|
| `src/sim.js` | The model: pure functions, same input gives the same timeline |
| `src/scenario.js` | Cluster, teams and the scenarios (data only) |
| `src/view.js` | Pure view helpers: data in, HTML and SVG text out |
| `src/app.js` | Page state and event wiring |
| `tests/` | Tests of the model and the view helpers |

## License

MIT, see `LICENSE`.
