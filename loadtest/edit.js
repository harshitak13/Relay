// k6 load test: many people editing at the same time, through Nginx and all 3 servers.
//   npm run scale:up  &&  npm run loadtest          (VUS=500 to change the number of users)
// 30 people share each event and everyone makes one edit per second.
import { check } from "k6";
import http from "k6/http";
import { Counter, Trend } from "k6/metrics";
import { WebSocket } from "k6/websockets";

const BASE = __ENV.BASE || "http://localhost:8080";
const VUS = Number(__ENV.VUS || 300);
const PEOPLE_PER_EVENT = 30;
const SESSION_MS = 60_000;

const ackTime = new Trend("edit_saved_ms", true); // edit sent -> confirmed as stored on disk
const seenTime = new Trend("edit_seen_by_others_ms", true); // edit sent -> on someone else's screen
const saved = new Counter("edits_saved");
const refused = new Counter("edits_refused");
const received = new Counter("updates_received");

export const options = {
  scenarios: {
    people: { executor: "per-vu-iterations", vus: VUS, iterations: 1, maxDuration: "3m" },
  },
  thresholds: {
    edit_saved_ms: ["p(95)<500"],
    edit_seen_by_others_ms: ["p(95)<500"],
    edits_refused: ["count==0"],
    checks: ["rate==1"],
  },
};

const uuid = () => crypto.randomUUID();
const json = { headers: { "Content-Type": "application/json" } };

export function setup() {
  const post = (path, body) => {
    const res = http.post(`${BASE}/api${path}`, JSON.stringify(body), json);
    if (res.status >= 300) throw new Error(`${path}: ${res.status} ${res.body}`);
    return res;
  };
  const signUp = post("/auth/register", {
    name: "Load",
    email: `load-${uuid()}@bots.test`,
    password: "correct-horse",
  });
  const cookie = Object.entries(signUp.cookies)
    .map(([name, [c]]) => `${name}=${c.value}`)
    .join("; ");
  const club = post("/clubs", { name: "Load test", domains: ["Tech"] }).json();
  const events = [];
  for (let i = 0; i < Math.ceil(VUS / PEOPLE_PER_EVENT); i++) {
    const body = { name: `Event ${i}`, eventDate: "2030-01-01" };
    events.push(post(`/clubs/${club.id}/events`, body).json("id"));
  }
  return { cookie, domainId: club.domains[0].id, events };
}

export default function ({ cookie, domainId, events }) {
  const eventId = events[__VU % events.length];
  const taskId = uuid();
  const sentAt = {};
  const url = `${BASE.replace("http", "ws")}/ws`;
  const ws = new WebSocket(url, null, { headers: { Cookie: cookie } });

  const edit = (type, payload) => {
    const now = Date.now();
    const op = {
      opId: uuid(),
      eventId,
      hlc: `${String(now).padStart(15, "0")}:0000:vu-${__VU}`,
      type,
      payload,
    };
    sentAt[op.opId] = now;
    ws.send(JSON.stringify({ t: "op", op }));
  };

  let joined = false;
  ws.onopen = () => ws.send(JSON.stringify({ t: "join", eventId, lastSeenSeq: 0 }));
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.t === "welcome" && !joined) {
      joined = true;
      edit("task.create", {
        taskId,
        domainId,
        title: `Task of ${__VU}`,
        description: "",
        ownerId: null,
        dueDate: null,
        plannedDays: 1,
      });
      let n = 0;
      // Start at a random moment, otherwise all edits would land in the same millisecond.
      setTimeout(() => {
        const timer = setInterval(() => {
          edit("task.update", { taskId, fields: { title: `VU ${__VU}, edit ${n++}` } });
        }, 1_000);
        setTimeout(() => clearInterval(timer), SESSION_MS - 5_000);
      }, Math.random() * 1_000);
      setTimeout(() => ws.close(), SESSION_MS);
    } else if (message.t === "ack") {
      ackTime.add(Date.now() - sentAt[message.opId]);
      saved.add(1);
    } else if (message.t === "nack") {
      refused.add(1);
    } else if (message.t === "ops") {
      for (const op of message.ops) {
        received.add(1);
        // All virtual users run on one machine, so the sender's clock is also ours.
        if (!sentAt[op.opId]) seenTime.add(Date.now() - Number(op.hlc.split(":")[0]));
      }
    }
  };
  ws.onclose = () => check(joined, { "joined the event": (ok) => ok });
}
