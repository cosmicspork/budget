import { describe, expect, it } from "vitest";
import { cleanName, normaliseKey, payeeKey } from "../src/rules/payee";

describe("payeeKey", () => {
  it("removes long runs of digits, dates and punctuation", () => {
    expect(payeeKey("POS 482910 CORNER CAFE 12/03")).toBe("POS CORNER CAFE");
    expect(payeeKey("corner  cafe - 2026-12-03 #4471")).toBe("CORNER CAFE");
    expect(payeeKey("CORNER CAFE 03DEC26, 12.03.2026")).toBe("CORNER CAFE");
    expect(payeeKey("Sam's Kiosk 12 Dec")).toBe("SAMS KIOSK");
  });

  it("keeps short numbers and words that only look like months", () => {
    expect(payeeKey("STALL 42")).toBe("STALL 42");
    expect(payeeKey("7 MARKET LANE")).toBe("7 MARKET LANE");
  });

  it("takes the payee pattern's first group when it matches", () => {
    expect(payeeKey("PAY/ROBIN VALE/ABCD/636209480996/APP", "^PAY/([^/]+)/")).toBe("ROBIN VALE");
    expect(payeeKey("CORNER CAFE 123456", "^PAY/([^/]+)/")).toBe("CORNER CAFE");
  });

  it("keeps the whole description when nothing would be left", () => {
    expect(payeeKey("  00412 99817 ")).toBe("00412 99817");
  });
});

describe("the length of a key", () => {
  const long = "CORNER CAFE ".repeat(20); // 240 characters

  it("is at most 200 characters, so descriptions that differ only after that share one", () => {
    expect(payeeKey(`${long}NORTH`)).toBe(payeeKey(`${long}SOUTH`));
    expect(payeeKey(`${long}NORTH`)).toBe(long.slice(0, 200).trim());
    expect(payeeKey("A".repeat(5000))).toBe("A".repeat(200));
  });

  it("counts and cuts whole characters", () => {
    const key = payeeKey("A" + "\u{20000}".repeat(300)); // two code units each
    expect([...key]).toHaveLength(200);
    expect(key.endsWith("\u{20000}")).toBe(true);
  });

  it("gives the same key for a captured name and for a key written by hand", () => {
    expect(payeeKey(`PAY/${long}/APP`, "^PAY/([^/]+)/")).toBe(normaliseKey(long));
    // A cut that lands after a space leaves none at the end.
    const spaced = `${"A".repeat(199)} B`;
    expect(normaliseKey(spaced)).toBe("A".repeat(199));
  });
});

describe("cleanName", () => {
  it("writes the key in title case", () => {
    expect(cleanName("ROBIN VALE")).toBe("Robin Vale");
    expect(cleanName("SAMS CAFE 42ND")).toBe("Sams Cafe 42nd");
  });
});
