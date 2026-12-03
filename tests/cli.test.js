import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, readFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseRecording } from "../src/recording.js";
import { trial } from "./helpers.js";

const run = promisify(execFile);
const BIN = fileURLToPath(new URL("../bin/rewind.js", import.meta.url));
const FIXTURES = fileURLToPath(new URL("./fixtures/lab-trial/", import.meta.url));
const rewind = (args, env = {}) => run(process.execPath, [BIN, ...args], { env: { ...process.env, ...env } }).catch((e) => e);

/** A stand-in for kubectl that prints the fixture of the resource it is asked for. */
async function fakeKubectl(failOn = "") {
  const dir = await mkdtemp(join(tmpdir(), "rewind-"));
  const script = `#!/bin/sh
for a in "$@"; do case "$a" in
  ${failOn ? `${failOn}*) echo "Error from server (Forbidden): no access" >&2; exit 1 ;;` : ""}
  clusterqueues*) cat "${FIXTURES}clusterqueues.json"; exit 0 ;;
  localqueues*) cat "${FIXTURES}localqueues.json"; exit 0 ;;
  workloads*) cat "${FIXTURES}workloads.json"; exit 0 ;;
  events) cat "${FIXTURES}events.json"; exit 0 ;;
  cohorts*) echo '{"items":[]}'; exit 0 ;;
esac; done
exit 1
`;
  await writeFile(join(dir, "kubectl"), script);
  await chmod(join(dir, "kubectl"), 0o755);
  return { dir, env: { PATH: `${dir}:${process.env.PATH}` } };
}

test("capture writes a valid recording from what kubectl returns", async () => {
  const { dir, env } = await fakeKubectl();
  const out = join(dir, "day.json");
  const r = await rewind(["capture", "-o", out, "--tick", "5", "--name", "lab", "--context", "kind-x"], env);
  assert.match(r.stderr, /5 workloads in 4 queue\(s\) written/);
  const rec = parseRecording(await readFile(out, "utf8"));
  assert.equal(rec.name, "lab");
  assert.equal(rec.tickSeconds, 5);
  assert.equal(rec.workloads.find((w) => w.name === "v-2").transitions.length, 5);
});

test("capture with --hash-names prints a recording without the real names", async () => {
  const { env } = await fakeKubectl();
  const r = await rewind(["capture", "--hash-names"], env);
  const rec = parseRecording(r.stdout);
  assert.equal(rec.workloads.length, 5);
  for (const name of ["vision", "robotics", "gpu-desk", "halvard", "v-2"]) assert.ok(!r.stdout.includes(name), name);
});

test("capture goes on without events and stops with a clear message without workloads", async () => {
  const noEvents = await fakeKubectl("events");
  const a = await rewind(["capture"], noEvents.env);
  assert.match(a.stderr, /could not read events, going on without it/);
  assert.match(parseRecording(a.stdout).notes.join(" "), /Events could not be read/);
  const noWorkloads = await fakeKubectl("workloads");
  const b = await rewind(["capture"], noWorkloads.env);
  assert.equal(b.code, 1);
  assert.match(b.stderr, /kubectl get workloads\.kueue\.x-k8s\.io failed: Error from server \(Forbidden\)/);
  assert.equal((await rewind(["capture", "--tick", "0.5"], noEvents.env)).code, 1);
});

test("report and check read a recording file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rewind-"));
  const file = join(dir, "trial.json");
  await writeFile(file, JSON.stringify(trial()));
  assert.match((await rewind(["check", file])).stdout, /valid recording: 5 workloads, 4 queue\(s\)/);
  const text = await rewind(["report", file, "--reclaim", "off", "--rate", "10"]);
  assert.match(text.stdout, /Evictions\s+1\s+0/);
  const json = JSON.parse((await rewind(["report", file, "--json"])).stdout);
  assert.equal(json.fidelity.score, 1);
  assert.equal((await rewind(["report", file, "--reclaim", "sometimes"])).code, 1);
  assert.equal((await rewind(["report", file, "--borrow", "all"])).code, 1);
  assert.match((await rewind(["report"])).stderr, /name a recording file/);
  await writeFile(file, "{}");
  assert.match((await rewind(["check", file])).stderr, /schema must be/);
});

test("without a command the usage is printed; an unknown command is an error", async () => {
  assert.match((await rewind([])).stdout, /rewind capture/);
  assert.match((await rewind(["help"])).stdout, /rewind report/);
  const r = await rewind(["explode"]);
  assert.equal(r.code, 2);
});
