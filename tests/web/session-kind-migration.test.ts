import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

// @verifies DES-WEB-STORY, DES-WEB-UPLOAD, DES-WEB-MCP, ARCH-WEB-STORY, REQ-WEB-09
describe("migration 0009 on a schema with rows (BUI-2136)", () => {
  it("BUI-2136 R1: migration 0009 run on a schema with existing rows marks only bound sessions as owner", async () => {
    const files = (await readdir("db/migrations")).filter(name => name.endsWith(".sql")).sort(),
      database = new PGlite(),
      boundId = "00000000-0000-4000-8000-000000000001",
      unboundId = "00000000-0000-4000-8000-000000000002",
      goneBoundId = "00000000-0000-4000-8000-000000000003",
      insertSession = (id: string, hash: string) =>
        database.query(
          "INSERT INTO owner_sessions (id, secret_hash, csrf_token, created_at, last_seen_at, expires_at, terms_version, upload_consent_version) VALUES ($1, $2, 'csrf', now(), now(), now() + interval '1 day', 'v1', 'v1')",
          [id, hash]
        );
    try {
      for (const file of files.filter(name => name < "0009")) await database.exec(await readFile(`db/migrations/${file}`, "utf8"));
      await insertSession(boundId, "hash-bound");
      await insertSession(unboundId, "hash-unbound");
      await database.query(
        "INSERT INTO mcp_owner_bindings (subject_hash, owner_session_id, bound_at) VALUES ('subject-a', $1, now()), ('subject-b', $2, now())",
        [boundId, goneBoundId]
      );

      await database.exec(await readFile("db/migrations/0009_session_kind.sql", "utf8"));

      const kinds = await database.query<{ id: string; kind: string }>("SELECT id, kind FROM owner_sessions ORDER BY id");
      expect(kinds.rows).toEqual([
        { id: boundId, kind: "owner" },
        { id: unboundId, kind: "public" },
      ]);

      await insertSession("00000000-0000-4000-8000-000000000004", "hash-new");
      const created = await database.query<{ kind: string }>("SELECT kind FROM owner_sessions WHERE secret_hash = 'hash-new'");
      expect(created.rows).toEqual([{ kind: "public" }]);
      await expect(database.query("UPDATE owner_sessions SET kind = 'admin' WHERE id = $1", [unboundId])).rejects.toThrow();
    } finally {
      await database.close();
    }
  });
});
