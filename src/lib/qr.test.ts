import { describe, it, expect } from "vitest";
import { buildMatrix } from "./qr";

/** Assert the 7×7 finder pattern (dark ring, white gap, dark 3×3 core) at (row0,col0). */
function expectFinder(m: boolean[][], row0: number, col0: number) {
  expect(m[row0]![col0]).toBe(true); // outer ring corner
  expect(m[row0]![col0 + 6]).toBe(true);
  expect(m[row0 + 6]![col0]).toBe(true);
  expect(m[row0 + 6]![col0 + 6]).toBe(true);
  expect(m[row0 + 1]![col0 + 1]).toBe(false); // white separator ring
  expect(m[row0 + 3]![col0 + 3]).toBe(true); // dark 3×3 core centre
}

describe("buildMatrix", () => {
  it("produces a square version-1 (21×21) matrix for a short payload", () => {
    const m = buildMatrix("HELLO");
    expect(m).toHaveLength(21);
    for (const row of m) expect(row).toHaveLength(21);
  });

  it("places the three finder patterns at the correct corners", () => {
    const m = buildMatrix("HELLO");
    const n = m.length;
    expectFinder(m, 0, 0); // top-left
    expectFinder(m, 0, n - 7); // top-right
    expectFinder(m, n - 7, 0); // bottom-left
  });

  it("lays a correct timing pattern on row/column 6", () => {
    const m = buildMatrix("HELLO");
    const n = m.length;
    for (let i = 8; i < n - 8; i++) {
      expect(m[6]![i]).toBe(i % 2 === 0);
      expect(m[i]![6]).toBe(i % 2 === 0);
    }
  });

  it("grows to a larger version as the payload grows", () => {
    const small = buildMatrix("x"); // v1 → 21
    const large = buildMatrix("x".repeat(60)); // needs > v1
    expect(large.length).toBeGreaterThan(small.length);
  });

  it("is deterministic and content-sensitive", () => {
    expect(buildMatrix("alpha")).toEqual(buildMatrix("alpha"));
    expect(buildMatrix("alpha")).not.toEqual(buildMatrix("bravo"));
  });

  it("throws rather than truncating when the payload exceeds v10 capacity", () => {
    expect(() => buildMatrix("x".repeat(400))).toThrow(/too large/);
  });
});

describe("otpauth URI", () => {
  it("encodes a realistic otpauth:// enrollment URI without error", () => {
    const uri = "otpauth://totp/Pricekin:user%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Pricekin";
    expect(buildMatrix(uri).length).toBeGreaterThanOrEqual(21);
  });
});
