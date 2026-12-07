// Spending → Overview: where the money goes, month by month, across every cash and card account.
import type { View } from "@brainbot/web-toolkit/shell";
import { legend, stackedBars, pageHead, pageTabs, section, dollars } from "@brainbot/web-toolkit/soft";
import { api, type Feed, type Spending } from "../api";
import { h, month, shortMonth } from "../fmt";

const TABS = [["#spending", "Overview"], ["#recurring", "Recurring"], ["#transactions", "Transactions"], ["#rules", "Rules"]] as const;
export const spendTabs = (on: string) => pageTabs("Spending pages", TABS, on);

/** Charts show the five biggest categories; the rest (and anything not sorted yet) fold into "Everything else". */
const TOP = 5;
const REST = "Everything else";

/** Open the Transactions page with these filters (it reads them once). */
export function showTransactions(f: { category?: string; account?: string; period?: string; q?: string }) {
  try { sessionStorage.setItem("fn-txn-filter", JSON.stringify(f)); } catch { /* the page opens unfiltered */ }
  location.hash = "#transactions";
}

export const SpendingView = (): View => ({
  async mount(el) {
    const [sp, feed] = await Promise.all([api.spending(13, "all"), api.feed()]);
    if (!sp.n) return el.replaceChildren(pageHead("Spending", "Where your money goes, from every cash and card account."), spendTabs("#spending"), empty(feed));
    el.replaceChildren(
      pageHead("Spending", "Where your money goes, less refunds. Card payments, moves between your own accounts and income don't count."),
      spendTabs("#spending"),
      byMonth(sp, chartKeys(sp)),
    );
  },
});

/** The five biggest categories over the year get the chart colors; everything else shares the neutral one. */
function chartKeys(sp: Spending): string[] {
  const sum = new Map<string, number>();
  for (const m of sp.by_month) for (const [k, v] of Object.entries(m.by)) sum.set(k, (sum.get(k) ?? 0) + v);
  const all = [...sum].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const named = all.filter((c) => c !== "Other" && c !== "Uncategorized");
  return all.length > TOP ? [...named.slice(0, TOP), REST] : named;
}
function byMonth(sp: Spending, keys: string[]): HTMLElement {
  const groups = sp.by_month.map((m) => {
    const parts: Record<string, number> = {};
    for (const [k, v] of Object.entries(m.by)) {
      const key = keys.includes(k) ? k : REST;
      if (v > 0) parts[key] = (parts[key] ?? 0) + v;
    }
    return { label: shortMonth(m.month), title: month(m.month), parts, notes: ["Click to see its transactions."] };
  });
  // The toolkit chart draws one focusable .fn-hit per month, in order; a click (or Enter) opens that month's transactions.
  const chart = stackedBars(groups, keys, { format: dollars, lowerIsBetter: true, height: 380 });
  chart.classList.add("fn-pickable");
  const open = (e: Event) => {
    const hit = (e.target as Element).closest(".fn-hit");
    const m = hit && sp.by_month[[...chart.querySelectorAll(".fn-hit")].indexOf(hit)];
    if (!m || chart.classList.contains("fn-going")) return;
    // Show the click took while the Transactions page loads: the month stays lit, the rest fade.
    chart.classList.add("fn-going");
    hit!.classList.add("fn-hit-on");
    showTransactions({ period: m.month });
  };
  chart.addEventListener("click", open);
  chart.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") open(e); });
  return section("By month", h("p", { class: "fn-muted fn-note" }, "Click a month to see its transactions. The last bar is this month so far."), chart, legend(keys));
}

function empty(feed: Feed): HTMLElement {
  return section("No transactions yet",
    h("p", { class: "fn-muted" }, feed.connected
      ? "The bank feed is connected. Match its accounts on the Linked banks page and the next sync brings in their transactions."
      : "Link your banks and every cash and card transaction shows up here, sorted by category."),
    h("a", { class: "tk-btn", href: "#accounts/banks" }, "Open linked banks"));
}
