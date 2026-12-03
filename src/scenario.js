/**
 * Scenarios. Halvard Motors is a fictional client; teams, tickets and the rate are made up for the model.
 * A scenario is data only: a question, the tickets of the day and the rules the page starts with.
 */
export const CLUSTER = Object.freeze({ gpus: 16, horizon: 36, startHour: 8 });

export const TEAMS = Object.freeze([
  { id: "vision", name: "Vision", nominal: 4, color: "#2a62c9" },
  { id: "simulation", name: "Simulation", nominal: 4, color: "#0b7f75" },
  { id: "speech", name: "Speech", nominal: 4, color: "#7347b8" },
  { id: "robotics", name: "Robotics", nominal: 4, color: "#b0336b" },
]);

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** What the view needs to know about the cluster of the lessons: one tick is one hour, the day starts Monday 08:00. */
export const LEARN = Object.freeze({
  mode: "learn", gpus: CLUSTER.gpus, horizon: CLUSTER.horizon, tickSeconds: 3600, teams: TEAMS,
  clock: (t) => {
    const h = CLUSTER.startHour + t;
    return `${DAYS[Math.floor(h / 24) % 7]} ${String(h % 24).padStart(2, "0")}:00`;
  },
});

const BACKGROUND = [
  { id: "S-1", team: "simulation", gpus: 4, hours: 24, arrival: 0 },
  { id: "P-1", team: "speech", gpus: 4, hours: 24, arrival: 0 },
];

export const SCENARIOS = Object.freeze([
  {
    id: "reclaim",
    title: "The owner wants its GPUs back",
    question: "A team borrows four idle GPUs. Six hours later the owner wants them back. Who pays?",
    lede: "Sixteen GPUs, four teams, four GPUs of quota each. Drag the time line, then change one rule and watch the same day end differently.",
    policy: { reclaim: true, borrowingLimit: 4 },
    workloads: [
      ...BACKGROUND,
      { id: "V-1", team: "vision", gpus: 1, hours: 3, arrival: 0 },
      { id: "V-2", team: "vision", gpus: 8, hours: 12, arrival: 1 },
      { id: "R-1", team: "robotics", gpus: 4, hours: 6, arrival: 9 },
    ],
  },
  {
    id: "idle",
    title: "Idle GPUs, waiting ticket",
    question: "Eight GPUs sit idle all day and one ticket never starts. Which rule keeps it out?",
    lede: "Vision asks for eight GPUs and owns four. Nobody else needs the other four. Change the borrowing limit and see when the ticket starts.",
    policy: { reclaim: true, borrowingLimit: 0 },
    workloads: [
      ...BACKGROUND,
      { id: "V-2", team: "vision", gpus: 8, hours: 12, arrival: 1 },
    ],
  },
  {
    id: "ceiling",
    title: "One GPU over the ceiling",
    question: "A team uses one GPU and asks for eight more. The ceiling is eight. What happens to the ticket?",
    lede: "One plus eight is nine, and nine is over quota plus borrowing limit. The ticket is not rejected. It waits for something that nobody told the team about.",
    policy: { reclaim: false, borrowingLimit: 4 },
    workloads: [
      ...BACKGROUND,
      { id: "V-1", team: "vision", gpus: 1, hours: 10, arrival: 0 },
      { id: "V-2", team: "vision", gpus: 8, hours: 12, arrival: 1 },
    ],
  },
]);

/** Tickets of scenario 01, kept as a named export for the model tests. */
export const WORKLOADS = SCENARIOS[0].workloads;

/** Example internal rate, EUR per GPU-hour. Replace it with your own number in the page. */
export const DEFAULT_RATE = 2.5;
