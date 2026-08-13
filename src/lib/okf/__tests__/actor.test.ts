import { describe, expect, it, vi } from "vitest";
import { loadStoredActor, storeActor, validateActor } from "../actor";

describe("OKF actor identity", () => {
  it.each(["human:alex", "process:nightly", "onyxwriter/0.1.17"])("accepts %s", (actor) => {
    expect(validateActor(actor)).toBe(actor);
  });

  it.each(["", "alex", "human:", "agent/", "human: alex", " process:x", "process:x ", "a:b:c"])("rejects %s", (actor) => {
    expect(() => validateActor(actor)).toThrow("explicit OKF actor");
  });

  it("persists only a valid explicit actor", () => {
    const storage = { getItem: vi.fn(() => "human:alex"), setItem: vi.fn() };
    expect(loadStoredActor(storage)).toBe("human:alex");
    expect(storeActor("process:review", storage)).toBe("process:review");
    expect(storage.setItem).toHaveBeenCalledWith("onyxwriter.okfActor", "process:review");
  });
});
