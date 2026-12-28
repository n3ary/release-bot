import { describe, expect, it } from "vitest";

describe("deliberately failing", () => {
  it("fails", () => {
    expect(1).toBe(2);
  });
});
