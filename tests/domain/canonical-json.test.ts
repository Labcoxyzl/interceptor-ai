import { describe, expect, it } from "vitest";

import { canonicalJson } from "@/domain/canonical-json";

describe("canonicalJson", () => {
  it("sorts object keys recursively without changing array order", () => {
    const input = {
      z: 1,
      a: {
        beta: true,
        alpha: [{ y: 2, x: 1 }],
      },
      m: null,
    };

    expect(canonicalJson(input)).toBe(
      '{"a":{"alpha":[{"x":1,"y":2}],"beta":true},"m":null,"z":1}',
    );
  });

  it("does not mutate the source object", () => {
    const input = { b: { d: 2, c: 1 }, a: 0 };
    const before = JSON.stringify(input);

    canonicalJson(input);

    expect(JSON.stringify(input)).toBe(before);
  });
});
