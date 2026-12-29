import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { MemoryStoryRepository } from "@/lib/web/memory-repository";
import { NeonStoryRepository, type NeonSql } from "@/lib/web/neon-repository";
import type { StoryRepository } from "@/lib/web/types";

/** A real Postgres inside the test process, with every migration applied, behind the same tagged template production uses. */
export async function realPostgres() {
  const database = new PGlite();
  for (const file of (await readdir("db/migrations")).filter(name => name.endsWith(".sql")).sort())
    await database.exec(await readFile(`db/migrations/${file}`, "utf8"));
  const sql: NeonSql = async (strings, ...values) =>
    (
      await database.query<Record<string, unknown>>(
        strings.reduce((text, part, index) => `${text}$${index}${part}`),
        values
      )
    ).rows;
  return { database, sql };
}

export type StoreFixture = { repository: StoryRepository; clear(): Promise<void>; close(): Promise<void> };

export const storyStores: Record<string, () => Promise<StoreFixture>> = {
  "in-memory store": async () => {
    const fixture: StoreFixture = {
      repository: new MemoryStoryRepository(),
      clear: async () => void (fixture.repository = new MemoryStoryRepository()),
      close: async () => {},
    };
    return fixture;
  },
  "Postgres store": async () => {
    const { database, sql } = await realPostgres();
    return {
      repository: new NeonStoryRepository(sql),
      clear: async () => void (await database.exec("TRUNCATE owner_sessions, operator_rate_limits CASCADE")),
      close: () => database.close(),
    };
  },
};
