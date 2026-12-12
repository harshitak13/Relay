// The real SDK against a fake Claude API: checks OUR side (the request we send, and that bad
// answers are thrown away), without a key and without spending money.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

let server: Server;
let reply: { stop_reason: string; text: string } | number;
let lastRequest: Record<string, unknown>;
let writeLines: typeof import("../src/insights/ai").writeLines;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      lastRequest = JSON.parse(body);
      res.setHeader("Content-Type", "application/json");
      if (typeof reply === "number") {
        res.statusCode = reply;
        res.end(JSON.stringify({ type: "error", error: { type: "x", message: "x" } }));
        return;
      }
      res.end(
        JSON.stringify({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "fake",
          content: [
            { type: "thinking", thinking: "", signature: "s" },
            { type: "text", text: reply.text },
          ],
          stop_reason: reply.stop_reason,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("ANTHROPIC_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("ANTHROPIC_API_KEY", "fake-key");
  vi.stubEnv("DATABASE_URL", "postgres://unused");
  vi.stubEnv("REDIS_URL", "redis://unused");
  vi.stubEnv("JWT_SECRET", "x".repeat(32));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  ({ writeLines } = await import("../src/insights/ai"));
});
afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});

const ask = () => writeLines("Summarise.", { completed: 3 }, 2);
const answer = (lines: string[], stop_reason = "end_turn") =>
  (reply = { stop_reason, text: JSON.stringify({ lines }) });

it("sends only the facts and returns the lines, limited to the maximum", async () => {
  answer(["3 tasks were finished.", " Second. ", "Third."]);
  expect(await ask()).toEqual(["3 tasks were finished.", "Second."]);
  expect(lastRequest.messages).toEqual([{ role: "user", content: '{"completed":3}' }]);
  expect(lastRequest.output_config).toMatchObject({ format: { type: "json_schema" } });
});

it("throws away answers with invented numbers, refusals, and cut-off answers", async () => {
  answer(["5 tasks were finished."]);
  expect(await ask()).toBeNull();
  answer(["3 tasks were finished."], "refusal");
  expect(await ask()).toBeNull();
  reply = { stop_reason: "max_tokens", text: '{"lines": ["3 ta' };
  expect(await ask()).toBeNull();
});

it("survives API errors", async () => {
  reply = 401;
  expect(await ask()).toBeNull();
});
