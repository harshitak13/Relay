import { Redis } from "ioredis";
import { config } from "./config";

let commands: Redis | undefined;
let subscriber: Redis | undefined;

function connect(): Redis {
  const redis = new Redis(config().redisUrl, { maxRetriesPerRequest: 3 });
  redis.on("error", (err) => console.error("Redis:", err.message));
  return redis;
}

export const redis = (): Redis => (commands ??= connect());

/** A Redis connection that has subscribed can't run normal commands, so pub/sub needs its own. */
const redisSubscriber = (): Redis => (subscriber ??= connect());

export const key = (...parts: string[]) => [config().redisPrefix, ...parts].join(":");

type Handler = (message: string) => void;
const handlers = new Map<string, Set<Handler>>();

/** Subscribes to a channel. Resolves once Redis confirms, i.e. nothing published after is missed. */
export async function subscribe(channel: string, handler: Handler): Promise<() => void> {
  const sub = redisSubscriber();
  if (sub.listenerCount("message") === 0) {
    sub.on("message", (ch: string, message: string) => {
      for (const h of [...(handlers.get(ch) ?? [])]) h(message);
    });
  }
  const set = handlers.get(channel) ?? new Set<Handler>();
  handlers.set(channel, set.add(handler));
  await sub.subscribe(channel);
  return () => {
    set.delete(handler);
    if (set.size === 0 && handlers.get(channel) === set) {
      handlers.delete(channel);
      sub.unsubscribe(channel).catch(() => {});
    }
  };
}

/** Returns how many servers were listening. 0 is a useful answer: that server is gone. */
export const publish = (channel: string, message: unknown): Promise<number> =>
  redis().publish(channel, JSON.stringify(message));

export async function closeRedis(): Promise<void> {
  await Promise.allSettled([commands?.quit(), subscriber?.quit()]);
  commands = subscriber = undefined;
  handlers.clear();
}
