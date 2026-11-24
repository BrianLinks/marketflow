import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { formatCompact, formatDelta, formatInt, formatMoney, formatMoneyAuto, formatPct, monthLabel, relativeTime, toCsv } from "../src/lib/format.js";

const usd = (amount: number) => ({ amount, currency: "USD" });

describe("money", () => {
  it("shows whole cents with a symbol and separators", () => {
    expect(formatMoney(usd(123456))).toBe("$1,234.56");
    expect(formatMoney(usd(5))).toBe("$0.05");
    expect(formatMoney(usd(0))).toBe("$0.00");
    expect(formatMoney(usd(-250))).toBe("-$2.50");
  });
  it("big headline numbers drop the cents; small ones keep them", () => {
    expect(formatMoneyAuto(usd(9_452_100))).toBe("$94,521");
    expect(formatMoneyAuto(usd(99_999))).toBe("$999.99");
    expect(formatMoneyAuto(usd(100_000))).toBe("$1,000");
  });
  it("respects the currency", () => {
    expect(formatMoney({ amount: 1000, currency: "EUR" })).toBe("€10.00");
  });
  it("property: it always round-trips back to the same cents", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }), (cents) => {
        const text = formatMoney(usd(cents)).replace(/[^0-9.]/g, "");
        expect(Math.round(Number(text) * 100)).toBe(Math.abs(cents));
      }),
    );
  });
});

describe("changes versus last period", () => {
  it("signs, colours and rounds them", () => {
    expect(formatDelta(6.4)).toEqual({ text: "+6.4%", tone: "up" });
    expect(formatDelta(-2.1)).toEqual({ text: "−2.1%", tone: "down" });
    expect(formatDelta(0)).toEqual({ text: "0.0%", tone: "flat" });
  });
  it("shows nothing when there is nothing to compare with", () => {
    expect(formatDelta(null)).toEqual({ text: "", tone: "none" });
  });
  it("huge changes lose their meaningless decimals", () => {
    expect(formatDelta(6270.3)).toEqual({ text: "+6,270%", tone: "up" });
    expect(formatDelta(-1500)).toEqual({ text: "−1,500%", tone: "down" });
    expect(formatDelta(999.9).text).toBe("+999.9%");
  });
});

describe("other formats", () => {
  it("percentages and counts", () => {
    expect(formatPct(78.25)).toBe("78.3%");
    expect(formatPct(null)).toBe("—");
    expect(formatInt(1247)).toBe("1,247");
  });
  it("axis labels are compact", () => {
    expect([0, 250, 999, 1000, 1500, 12000, 2_500_000].map(formatCompact)).toEqual(["0", "250", "999", "1K", "1.5K", "12K", "2.5M"]);
  });
  it("relative times", () => {
    const now = new Date("2026-06-17T12:00:00Z");
    const ago = (s: number) => new Date(now.getTime() - s * 1000).toISOString();
    expect([ago(5), ago(120), ago(7200), ago(172_800)].map((t) => relativeTime(t, now))).toEqual(["just now", "2 min ago", "2 h ago", "2 d ago"]);
  });
  it("month labels", () => {
    expect(monthLabel("2026-06")).toBe("Jun 2026");
    expect(monthLabel("2025-12")).toBe("Dec 2025");
  });
});

describe("CSV export", () => {
  it("joins cells and rows", () => {
    expect(toCsv([["Date", "Net"], ["2026-06-01", 12.5]])).toBe("Date,Net\r\n2026-06-01,12.5");
  });
  it("quotes cells that contain commas, quotes or line breaks", () => {
    expect(toCsv([['a,b', 'say "hi"', "two\nlines"]])).toBe('"a,b","say ""hi""","two\nlines"');
  });
  it("defuses text that a spreadsheet would run as a formula, but leaves real numbers alone", () => {
    expect(toCsv([["=SUM(A1)", "+1", "-1", "@x"]])).toBe("'=SUM(A1),'+1,'-1,'@x");
    expect(toCsv([[-5, 0.5]])).toBe("-5,0.5");
  });
  it("property: quoting never loses or changes the text", () => {
    fc.assert(
      fc.property(fc.array(fc.array(fc.string({ unit: "grapheme-ascii", maxLength: 12 }), { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 5 }), (rows) => {
        const csv = toCsv(rows);
        const parsed: string[][] = [];
        let row: string[] = [], cell = "", quoted = false;
        for (let i = 0; i < csv.length; i++) {
          const c = csv[i];
          if (quoted) { if (c === '"' && csv[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
          else if (c === '"') quoted = true;
          else if (c === ",") { row.push(cell); cell = ""; }
          else if (c === "\r" && csv[i + 1] === "\n") { row.push(cell); parsed.push(row); row = []; cell = ""; i++; }
          else cell += c;
        }
        row.push(cell); parsed.push(row);
        const defused = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);
        expect(parsed).toEqual(rows.map((r) => r.map(defused)));
      }),
    );
  });
});
