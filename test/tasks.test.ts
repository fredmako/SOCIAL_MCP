import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { TaskStore } from "../src/tasks.js";

test("persists tasks and recovers in-progress work after restart", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "webagent-tasks-"));
  try {
    const first = new TaskStore(dir);
    const task = await first.create({ url: "https://example.com", maxCharacters: 1000 });
    const claimed = await first.claimNext();
    assert.equal(claimed?.id, task.id);
    assert.equal(claimed?.status, "running");

    const restarted = new TaskStore(dir);
    await restarted.recover();
    const recovered = await restarted.get(task.id);
    assert.equal(recovered?.status, "queued");
    assert.equal(recovered?.progress, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("cancels queued tasks and records a running cancellation request", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "webagent-tasks-"));
  try {
    const store = new TaskStore(dir);
    const queued = await store.create({ url: "https://example.com", maxCharacters: 1000 });
    const cancelled = await store.cancel(queued.id);
    assert.equal(cancelled?.status, "cancelled");

    const active = await store.create({ url: "https://example.org", maxCharacters: 1000 });
    await store.claimNext();
    const requested = await store.cancel(active.id);
    assert.equal(requested?.status, "running");
    assert.equal(requested?.cancellationRequested, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("separate tenant stores cannot read each other's tasks", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "webagent-tenant-tasks-"));
  try {
    const alpha = new TaskStore(path.join(dir, "alpha"));
    const beta = new TaskStore(path.join(dir, "beta"));
    const task = await alpha.create({ url: "https://example.com", maxCharacters: 1000 });
    assert.equal((await alpha.get(task.id))?.id, task.id);
    assert.equal(await beta.get(task.id), undefined);
    assert.equal((await beta.list()).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
