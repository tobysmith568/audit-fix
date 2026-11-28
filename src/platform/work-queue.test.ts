import { describe, expect, it } from "bun:test";
import { MemoryWorkQueue } from "./memory-work-queue";
import {
  cloudflareWorkQueue,
  isQueueBinding,
  unavailableWorkQueue,
  type QueueBinding
} from "./work-queue";

describe("work queues", () => {
  const recordingBinding = () => {
    const singles: unknown[] = [];
    const batches: { body: unknown }[][] = [];
    const binding: QueueBinding = {
      send: async message => {
        singles.push(message);
      },
      sendBatch: async messages => {
        batches.push([...messages]);
      }
    };
    return { binding, singles, batches };
  };

  describe("cloudflareWorkQueue", () => {
    it("sends a job as the message body", async () => {
      const { binding, singles } = recordingBinding();
      const queue = cloudflareWorkQueue<{ n: number }>(binding);

      await queue.send({ n: 1 });

      expect(singles).toEqual([{ n: 1 }]);
    });

    it("wraps each job of a batch as a message", async () => {
      const { binding, batches } = recordingBinding();
      const queue = cloudflareWorkQueue<number>(binding);

      await queue.sendBatch([1, 2, 3]);

      expect(batches).toEqual([[{ body: 1 }, { body: 2 }, { body: 3 }]]);
    });

    it("splits a large batch into the 100 messages a queue accepts at a time, keeping the order", async () => {
      const { binding, batches } = recordingBinding();
      const queue = cloudflareWorkQueue<number>(binding);
      const jobs = Array.from({ length: 250 }, (_, index) => index);

      await queue.sendBatch(jobs);

      const sizes = batches.map(batch => batch.length);
      const bodies = batches.flatMap(batch => batch.map(message => message.body));
      expect(sizes).toEqual([100, 100, 50]);
      expect(bodies).toEqual(jobs);
    });

    it("sends exactly 100 jobs as one batch", async () => {
      const { binding, batches } = recordingBinding();
      const queue = cloudflareWorkQueue<number>(binding);

      const jobs = Array.from({ length: 100 }, (_, index) => index);
      await queue.sendBatch(jobs);

      expect(batches).toHaveLength(1);
    });

    it("sends nothing for an empty batch", async () => {
      const { binding, batches } = recordingBinding();
      const queue = cloudflareWorkQueue<number>(binding);

      await queue.sendBatch([]);

      expect(batches).toEqual([]);
    });
  });

  describe("isQueueBinding", () => {
    it("recognises something with send and sendBatch", () => {
      const { binding } = recordingBinding();

      const recognised = isQueueBinding(binding);
      expect(recognised).toBe(true);
    });

    it.each([
      [undefined],
      [null],
      ["queue"],
      [{}],
      [{ send: () => undefined }],
      [{ sendBatch: 1, send: 2 }]
    ])("does not recognise %p", value => {
      const recognised = isQueueBinding(value);
      expect(recognised).toBe(false);
    });
  });

  describe("unavailableWorkQueue", () => {
    it("fails every use with the reason it was given", async () => {
      const queue = unavailableWorkQueue<number>("create the queue first");

      const single = queue.send(1);
      const batch = queue.sendBatch([1]);

      await expect(single).rejects.toThrow("create the queue first");
      await expect(batch).rejects.toThrow("create the queue first");
    });
  });

  describe("MemoryWorkQueue", () => {
    it("holds jobs until they are taken, and remembers everything that was sent", async () => {
      const queue = new MemoryWorkQueue<number>();
      await queue.send(1);
      await queue.sendBatch([2, 3]);

      const taken = queue.take();

      expect(taken).toEqual([1, 2, 3]);
      expect(queue.pending).toBe(0);
      expect(queue.sent).toEqual([1, 2, 3]);
      expect(queue.batches).toBe(1);
    });
  });
});
