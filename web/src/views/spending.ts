// Spending → Overview: where the money goes, month by month, across every cash and card account.
import type { View } from "@brainbot/web-toolkit/shell";
import { legend, stackedBars, pageHead, pageTabs, section, dollars, muted, withTip } from "@brainbot/web-toolkit/soft";
import { button, table } from "@brainbot/web-toolkit/components";
import { api, type Feed, type Spending } from "../api";
import { h, month, pct, shortMonth, usd0, usd2 } from "../fmt";
import { catColor } from "../cats";
import { txnRow } from "./transactions";

const TABS = [["#spending", "Overview"], ["#recurring", "Recurring"], ["#transactions", "Transactions"], ["#rules", "Rules"]] as const;
export const spendTabs = (on: string) => pageTabs("Spending pages", TABS, on);

/** Charts show the five biggest categories; the rest (and anything not sorted yet) fold into "Everything else". */
const TOP = 5;
const REST = "Everything else";
type Month = Spending["by_month"][number];
/** The month clicked on the chart, kept across re-renders (fixing a category re-mounts the page). */
let picked: string | null = null;

/** Open the Transactions page with these filters (it reads them once). */
export function showTransactions(f: { category?: string; account?: string; period?: string; q?: string }) {
  try { sessionStorage.setItem("fn-txn-filter", JSON.stringify(f)); } catch { /* the page opens unfiltered */ }
  location.hash = "#transactions";
}

export const SpendingView = (): View => ({
  async mount(el) {
    const [sp, feed] = await Promise.all([api.spending(13, "all"), api.feed()]);
    if (!sp.n) return el.replaceChildren(pageHead("Spending", "Where your money goes, from every cash and card account."), spendTabs("#spending"), empty(feed));
    if (!sp.by_month.some((m) => m.month === picked)) picked = null;
    const detail = h("div", {});
    el.replaceChildren(
      pageHead("Spending", "Where your money goes, less refunds. Card payments, moves between your own accounts and income don't count."),
      spendTabs("#spending"),
      byMonth(sp, chartKeys(sp), detail),
      detail,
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
function byMonth(sp: Spending, keys: string[], detail: HTMLElement): HTMLElement {
  const groups = sp.by_month.map((m) => {
    const parts: Record<string, number> = {};
    for (const [k, v] of Object.entries(m.by)) {
      const key = keys.includes(k) ? k : REST;
      if (v > 0) parts[key] = (parts[key] ?? 0) + v;
    }
    return { label: shortMonth(m.month), title: month(m.month), parts, notes: ["Click to see its categories and transactions."] };
  });
  // The toolkit chart draws one focusable .fn-hit per month, in order; a click (or Enter) opens that month underneath.
  const chart = stackedBars(groups, keys, { format: dollars, lowerIsBetter: true, height: 380 });
  chart.classList.add("fn-pickable");
  const hits = () => [...chart.querySelectorAll(".fn-hit")];
  // The picked month stays lit and the rest fade; the chart redraws on resize, so mark it again after each draw.
  const mark = () => {
    const i = sp.by_month.findIndex((m) => m.month === picked);
    chart.classList.toggle("fn-picked", i >= 0);
    hits().forEach((x, j) => x.classList.toggle("fn-hit-on", j === i));
  };
  new MutationObserver(mark).observe(chart, { childList: true });
  const open = (e: Event) => {
    const hit = (e.target as Element).closest(".fn-hit");
    const m = hit && sp.by_month[hits().indexOf(hit)];
    if (!m) return;
    picked = picked === m.month ? null : m.month; // clicking the open month again closes it
    mark();
    if (picked) monthDetail(detail, m, true); else detail.replaceChildren();
  };
  chart.addEventListener("click", open);
  chart.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") open(e); });
  const m = sp.by_month.find((x) => x.month === picked);
  if (m) monthDetail(detail, m, false);
  return section("By month", h("p", { class: "fn-muted fn-note" }, "Click a month to see where it went. The last bar is this month so far."), chart, legend(keys));
}

/** One month: a donut of every category, then the month's spending transactions. */
function monthDetail(box: HTMLElement, m: Month, scroll: boolean) {
  const parts = Object.entries(m.by).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const sum = parts.reduce((s, [, v]) => s + v, 0);
  const cats = h("ul", { class: "fn-month-cats" }, ...parts.map(([c, v]) => h("li", {},
    h("i", { style: `background:${catColor(c)}` }), h("span", {}, c), h("strong", {}, usd0(v)), h("small", { class: "fn-muted" }, share(v / sum)))));
  const list = h("div", { class: "fn-month-txns" }, muted("Loading its transactions…"));
  const card = section(month(m.month), h("div", { class: "fn-month-split" }, donut(parts, sum, m.total), cats), list);
  box.replaceChildren(card);
  if (scroll) {
    const top = card.getBoundingClientRect().top;
    if (top > innerHeight - 200) scrollBy({ top: top - innerHeight * 0.3, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
  const [y, mo] = m.month.split("-").map(Number);
  api.transactions({ from: `${m.month}-01`, to: new Date(y, mo, 0).toLocaleDateString("en-CA"), spending: "1", limit: "1000" }).then((d) => {
    if (!card.isConnected) return;
    const rows = d.transactions;
    let shown = 25;
    const draw = () => {
      const tbl = table({ columns: ["Date", "Merchant", "Account", "Category", "Amount"], rows: rows.slice(0, shown).map((t) => {
        const [, desc, account, tag, amount] = txnRow(t, d.categories);
        // A phone only has room for the merchant and amount: the date, account and category go under the merchant.
        (desc as HTMLElement).append(h("small", { class: "fn-muted fn-phone-only" }, `${dayOf(t.posted)}, ${t.account}`),
          h("div", { class: "fn-phone-only fn-month-tag" }, txnRow(t, d.categories)[3]));
        return [h("span", { class: "fn-nowrap" }, dayOf(t.posted)), desc, account, tag, amount];
      }) });
      tbl.classList.add("fn-month-table");
      list.replaceChildren(rows.length ? tbl : muted("No spending this month."),
        ...(rows.length > shown ? [h("div", { class: "fn-more" }, button({ label: `Show all (${rows.length})`, onClick: () => { shown = rows.length; draw(); } }))] : []));
    };
    draw();
  });
}

/** "Nov 30": the month is already in the card's title. */
const dayOf = (iso: string) => new Date(`${iso}T00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const share = (f: number) => (f < 0.005 ? "<1%" : pct(f));

/** A donut of the month's categories; hover, focus or tap a slice for its amount. */
function donut(parts: [string, number][], sum: number, total: number): HTMLElement {
  const NS = "http://www.w3.org/2000/svg", R = 80, C = 2 * Math.PI * R;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 200 200");
  svg.setAttribute("class", "fn-donut");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", parts.map(([c, v]) => `${c} ${usd0(v)}`).join(", "));
  let at = 0;
  for (const [c, v] of parts) {
    const len = (v / sum) * C, gap = parts.length > 1 && len > 4 ? 2 : 0;
    const arc = document.createElementNS(NS, "circle");
    for (const [k, val] of Object.entries({ cx: 100, cy: 100, r: R, fill: "none", stroke: catColor(c), "stroke-width": 26,
      "stroke-dasharray": `${len - gap} ${C - len + gap}`, "stroke-dashoffset": -at, transform: "rotate(-90 100 100)", tabindex: 0 })) arc.setAttribute(k, String(val));
    svg.append(withTip(arc, () => [h("strong", {}, c), h("div", { class: "fn-tip-value" }, usd2(v)), h("div", { class: "fn-tip-sub" }, `${share(v / sum)} of the month`)]));
    at += len;
  }
  return h("div", { class: "fn-donut-box" }, svg, h("div", { class: "fn-donut-mid" }, h("strong", {}, usd0(total)), h("small", { class: "fn-muted" }, "spent")));
}

function empty(feed: Feed): HTMLElement {
  return section("No transactions yet",
    h("p", { class: "fn-muted" }, feed.connected
      ? "The bank feed is connected. Match its accounts on the Linked banks page and the next sync brings in their transactions."
      : "Link your banks and every cash and card transaction shows up here, sorted by category."),
    h("a", { class: "tk-btn", href: "#accounts/banks" }, "Open linked banks"));
}
