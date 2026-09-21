import { beforeEach, describe, expect, it } from "vitest";
import { FactsRepo } from "../src/database/repositories";
import { MemoryStore } from "../src/database/store";
import { decideFactWrite } from "../src/database/repositories";
import { expiredFacts, expiringFacts, scanContext } from "../src/core/memory/matching";
import type { Fact } from "../src/core/types";

let store: MemoryStore;
let repo: FactsRepo;

beforeEach(async () => {
  store = new MemoryStore();
  await store.init();
  repo = new FactsRepo(store);
});

describe("knowledge vault CRUD", () => {
  it("adds a fact with provenance and a first ledger entry", async () => {
    const result = await repo.add({ label: "Database", value: "MySQL", provenance: "USER_CONFIRMED", category: "project" });
    expect(result.action).toBe("created");
    expect(result.fact?.key).toBe("database");
    expect(result.fact?.version).toBe(1);
    const versions = await repo.listVersions(result.fact!.id);
    expect(versions).toHaveLength(1);
    expect(versions[0].value).toBe("MySQL");
  });

  it("edits a fact and keeps the previous value in the change ledger", async () => {
    const created = await repo.add({ label: "Database", value: "MySQL", provenance: "USER_CONFIRMED" });
    const updated = await repo.replaceValue(created.fact!, "PostgreSQL", { reason: "migrated", confirm: true });
    expect(updated.version).toBe(2);
    const versions = await repo.listVersions(updated.id);
    expect(versions.map((v) => v.value)).toEqual(["MySQL", "MySQL"]);
    expect(versions[0].version).toBe(1);
  });

  it("restores a previous version and records the restore as a new version", async () => {
    const created = await repo.add({ label: "Database", value: "MySQL" });
    const updated = await repo.replaceValue(created.fact!, "PostgreSQL", { reason: "test", confirm: true });
    const versions = await repo.listVersions(updated.id);
    const oldest = versions.find((v) => v.value === "MySQL")!;
    const restored = await repo.restoreVersion(updated.id, oldest.id);
    expect(restored.fact?.value).toBe("MySQL");
    expect(restored.fact?.version).toBe(3);
    expect(restored.reason).toContain("Restored");
  });

  it("deletes a fact and its ledger", async () => {
    const created = await repo.add({ label: "Database", value: "MySQL" });
    const result = await repo.remove(created.fact!.id);
    expect(result.factRemoved).toBe(true);
    expect(result.versionsRemoved).toBe(1);
    expect(await repo.list()).toHaveLength(0);
  });

  it("archives instead of deleting on request", async () => {
    const created = await repo.add({ label: "Old plan", value: "Free tier" });
    await repo.archive(created.fact!.id);
    const facts = await repo.list();
    expect(facts[0].status).toBe("archived");
    expect(facts).toHaveLength(1);
  });

  it("updates metadata without touching the value or its ledger", async () => {
    const created = await repo.add({ label: "Database", value: "MySQL" });
    await repo.updateMeta(created.fact!.id, { label: "Primary database", aliases: ["db"], category: "project" });
    const fact = await repo.get(created.fact!.id);
    expect(fact?.label).toBe("Primary database");
    expect(fact?.value).toBe("MySQL");
    expect(fact?.key).toBe("primary database");
    expect(await repo.listVersions(fact!.id)).toHaveLength(1);
  });
});

describe("provenance policy", () => {
  it("never silently replaces a user-confirmed fact with an AI-generated claim", () => {
    const existing: Fact = {
      id: "f1",
      key: "database",
      label: "Database",
      value: "MySQL",
      aliases: [],
      category: "project",
      provenance: "USER_CONFIRMED",
      source: "user",
      projectId: null,
      status: "active",
      createdAt: 0,
      updatedAt: 0,
      lastConfirmedAt: 0,
      expiresAt: null,
      version: 1,
      matchCount: 0,
      encrypted: false,
    };
    const decision = decideFactWrite(existing, { value: "MongoDB", provenance: "AI_GENERATED" });
    expect(decision.action).toBe("needs_confirmation");
    expect(decision.reason).toContain("does not overwrite");
  });

  it("allows a stronger provenance to replace a weaker one", () => {
    const existing: Fact = {
      id: "f1",
      key: "database",
      label: "Database",
      value: "MongoDB",
      aliases: [],
      category: "project",
      provenance: "AI_GENERATED",
      source: "chatgpt",
      projectId: null,
      status: "unverified",
      createdAt: 0,
      updatedAt: 0,
      lastConfirmedAt: 0,
      expiresAt: null,
      version: 1,
      matchCount: 0,
      encrypted: false,
    };
    expect(decideFactWrite(existing, { value: "MySQL", provenance: "USER_CONFIRMED" }).action).toBe("updated");
    expect(decideFactWrite(existing, { value: "MySQL", provenance: "AI_GENERATED" }).action).toBe("updated");
  });

  it("reports an unchanged value instead of writing", () => {
    const existing = {
      id: "f1",
      key: "database",
      label: "Database",
      value: "MySQL",
      aliases: [],
      category: "project" as const,
      provenance: "USER_CONFIRMED" as const,
      source: "user",
      projectId: null,
      status: "active" as const,
      createdAt: 0,
      updatedAt: 0,
      lastConfirmedAt: 0,
      expiresAt: null,
      version: 1,
      matchCount: 0,
      encrypted: false,
    };
    expect(decideFactWrite(existing, { value: "mysql", provenance: "AI_GENERATED" }).action).toBe("unchanged");
  });
});

describe("expiring facts", () => {
  it("flags expired facts but never deletes them", async () => {
    const created = await repo.add({ label: "Exam date", value: "20 September 2026", expiresAt: Date.now() - 1000 });
    const facts = await repo.list();
    expect(facts).toHaveLength(1);
    const expired = expiredFacts(facts);
    expect(expired).toHaveLength(1);
    expect(expired[0].fact.id).toBe(created.fact!.id);
  });

  it("warns about facts expiring soon", async () => {
    await repo.add({ label: "Trial ends", value: "soon", expiresAt: Date.now() + 2 * 86_400_000 });
    const facts = await repo.list();
    expect(expiringFacts(facts, 7)).toHaveLength(1);
    expect(expiringFacts(facts, 1)).toHaveLength(0);
  });

  it("surfaces stale facts during a conflict scan", async () => {
    await repo.add({ label: "Database", value: "MySQL", expiresAt: Date.now() - 86_400_000, provenance: "USER_CONFIRMED" });
    const facts = await repo.list();
    const scan = scanContext("The app uses MySQL.", facts);
    expect(scan.staleFacts).toHaveLength(1);
  });
});
