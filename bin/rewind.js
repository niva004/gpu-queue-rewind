#!/usr/bin/env node
/**
 * rewind: capture a recording from a cluster that runs Kueue, check one, or print the what-if report.
 * Capture only reads (kubectl get) with the credentials of the current user and installs nothing.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs, promisify } from "node:util";
import { fromKube } from "../src/capture.js";
import { anonymize, parseRecording, validateRecording } from "../src/recording.js";
import { report, reportText } from "../src/report.js";
import { RECLAIM_CHOICES, BORROW_CHOICES } from "../src/whatif.js";

const run = promisify(execFile);

const USAGE = `rewind, a flight recorder and what-if for GPU queues managed by Kueue

  rewind capture [-o file.json] [--context name] [--kubeconfig file] [--resource nvidia.com/gpu]
                 [--cohort name] [--since 2026-01-31T08:00:00Z] [--tick seconds] [--name text] [--hash-names]
      Reads ClusterQueues, LocalQueues, Workloads and Workload events and writes a recording.
      Needs get and list on those resources. Nothing is written to the cluster.

  rewind report file.json [--reclaim recorded|on|off] [--borrow recorded|none|unlimited] [--rate 2.5] [--json]
      Prints what happened next to what the model says would have happened under other rules.

  rewind check file.json
      Says whether the file is a valid recording.`;

const READS = [
  ["clusterQueues", ["get", "clusterqueues.kueue.x-k8s.io", "-o", "json"], true],
  ["localQueues", ["get", "localqueues.kueue.x-k8s.io", "-A", "-o", "json"], true],
  ["workloads", ["get", "workloads.kueue.x-k8s.io", "-A", "-o", "json"], true],
  ["events", ["get", "events", "-A", "--field-selector", "involvedObject.kind=Workload", "-o", "json"], false],
  ["cohorts", ["get", "cohorts.kueue.x-k8s.io", "-o", "json"], false],
];

async function kubectl(args, flags) {
  const base = ["--request-timeout=30s", ...(flags.context ? ["--context", flags.context] : []), ...(flags.kubeconfig ? ["--kubeconfig", flags.kubeconfig] : [])];
  const { stdout } = await run("kubectl", [...base, ...args], { maxBuffer: 512 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function capture(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: "string", short: "o" }, context: { type: "string" }, kubeconfig: { type: "string" },
      resource: { type: "string", default: "nvidia.com/gpu" }, cohort: { type: "string" }, since: { type: "string" },
      tick: { type: "string" }, name: { type: "string" }, "hash-names": { type: "boolean", default: false },
    },
  });
  const tickSeconds = values.tick === undefined ? undefined : Number(values.tick);
  if (tickSeconds !== undefined && (!Number.isInteger(tickSeconds) || tickSeconds < 1)) throw new Error("--tick must be a whole number of seconds");
  const kube = {};
  for (const [key, args, required] of READS) {
    try {
      kube[key] = await kubectl(args, values);
    } catch (error) {
      if (required) throw new Error(`kubectl ${args.slice(0, 2).join(" ")} failed: ${String(error.stderr ?? error.message).trim().split("\n")[0]}`);
      process.stderr.write(`rewind: could not read ${key}, going on without it\n`);
    }
  }
  const built = fromKube(kube, { capturedAt: new Date().toISOString(), resource: values.resource, cohort: values.cohort, since: values.since, tickSeconds, name: values.name });
  const salt = randomBytes(16);
  const code = (kind, name) => `${kind}-${createHash("sha256").update(salt).update(name).digest("hex").slice(0, 8)}`;
  const recording = validateRecording(values["hash-names"] ? anonymize(built, code) : built);
  const text = `${JSON.stringify(recording, null, 2)}\n`;
  if (values.out) {
    await writeFile(values.out, text);
    process.stderr.write(`rewind: ${recording.workloads.length} workloads in ${recording.queues.length} queue(s) written to ${values.out}\n`);
    for (const note of [...recording.notes, ...recording.unsupported.map((u) => `Not modelled: ${u}.`)]) process.stderr.write(`rewind: ${note}\n`);
  } else process.stdout.write(text);
}

async function load(file) {
  if (!file) throw new Error("name a recording file");
  return parseRecording(await readFile(file, "utf8"));
}

async function reportCommand(argv) {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: { reclaim: { type: "string", default: "recorded" }, borrow: { type: "string", default: "recorded" }, rate: { type: "string", default: "2.5" }, json: { type: "boolean", default: false } },
  });
  if (!RECLAIM_CHOICES.includes(values.reclaim)) throw new Error(`--reclaim must be one of ${RECLAIM_CHOICES.join(", ")}`);
  if (!BORROW_CHOICES.includes(values.borrow)) throw new Error(`--borrow must be one of ${BORROW_CHOICES.join(", ")}`);
  const result = report(await load(positionals[0]), { rules: { reclaim: values.reclaim, borrow: values.borrow }, rate: Number(values.rate) });
  process.stdout.write(`${values.json ? JSON.stringify(result, null, 2) : reportText(result)}\n`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "capture") return capture(rest);
  if (command === "report") return reportCommand(rest);
  if (command === "check") {
    const recording = await load(rest[0]);
    process.stdout.write(`valid recording: ${recording.workloads.length} workloads, ${recording.queues.length} queue(s)\n`);
    return undefined;
  }
  process.stdout.write(`${USAGE}\n`);
  if (command && command !== "help" && command !== "--help") process.exitCode = 2;
  return undefined;
}

main().catch((error) => {
  process.stderr.write(`rewind: ${error.message}\n`);
  process.exitCode = 1;
});
