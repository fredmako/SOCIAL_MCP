import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type TaskStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export interface AgentTask {
  id: string;
  type: "read_url";
  input: { url: string; maxCharacters: number };
  status: TaskStatus;
  progress: number;
  message: string;
  createdAt: string;
  updatedAt: string;
  result?: { url: string; title: string; text: string };
  error?: string;
  cancellationRequested?: boolean;
}
interface State { tasks: AgentTask[] }

export class TaskStore {
  private readonly filePath: string;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, "tasks.json");
  }

  private async readState(): Promise<State> {
    try {
      const value = JSON.parse(await readFile(this.filePath, "utf8")) as State;
      return { tasks: Array.isArray(value.tasks) ? value.tasks : [] };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { tasks: [] };
      throw error;
    }
  }

  private async writeState(state: State): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temp = this.filePath + "." + randomUUID() + ".tmp";
    await writeFile(temp, JSON.stringify(state, null, 2), { mode: 0o600, flag: "wx" });
    await rename(temp, this.filePath);
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.chain.then(operation, operation);
    this.chain = result.then(() => undefined, () => undefined);
    return result;
  }

  async recover(): Promise<void> {
    await this.serial(async () => {
      const state = await this.readState();
      const now = new Date().toISOString();
      for (const task of state.tasks) {
        if (task.status === "running") {
          task.status = "queued";
          task.progress = 0;
          task.message = "Recovered after service restart";
          task.updatedAt = now;
        }
      }
      await this.writeState(state);
    });
  }

  async create(input: AgentTask["input"]): Promise<AgentTask> {
    return this.serial(async () => {
      const state = await this.readState();
      const now = new Date().toISOString();
      const task: AgentTask = {
        id: randomUUID(), type: "read_url", input, status: "queued",
        progress: 0, message: "Waiting for a worker", createdAt: now, updatedAt: now,
      };
      state.tasks.unshift(task);
      await this.writeState(state);
      return task;
    });
  }

  async list(limit = 20): Promise<AgentTask[]> {
    return this.serial(async () => (await this.readState()).tasks.slice(0, limit));
  }

  async get(id: string): Promise<AgentTask | undefined> {
    return this.serial(async () => (await this.readState()).tasks.find((task) => task.id === id));
  }

  async cancel(id: string): Promise<AgentTask | undefined> {
    return this.serial(async () => {
      const state = await this.readState();
      const task = state.tasks.find((item) => item.id === id);
      if (!task) return undefined;
      if (task.status === "queued") {
        task.status = "cancelled";
        task.message = "Cancelled before execution";
        task.updatedAt = new Date().toISOString();
        await this.writeState(state);
      } else if (task.status === "running") {
        task.cancellationRequested = true;
        task.message = "Cancellation requested";
        task.updatedAt = new Date().toISOString();
        await this.writeState(state);
      }
      return task;
    });
  }

  async claimNext(): Promise<AgentTask | undefined> {
    return this.serial(async () => {
      const state = await this.readState();
      const task = state.tasks.find((item) => item.status === "queued");
      if (!task) return undefined;
      task.status = "running";
      task.progress = 5;
      task.message = "Worker started";
      task.updatedAt = new Date().toISOString();
      await this.writeState(state);
      return task;
    });
  }

  async update(id: string, patch: Partial<Pick<AgentTask, "status" | "progress" | "message" | "result" | "error">>): Promise<void> {
    await this.serial(async () => {
      const state = await this.readState();
      const task = state.tasks.find((item) => item.id === id);
      if (!task) return;
      Object.assign(task, patch, { updatedAt: new Date().toISOString() });
      await this.writeState(state);
    });
  }
}
