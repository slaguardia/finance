// Spending → Overview: where the money goes, month by month, across every cash and card account.
import type { View } from "@brainbot/web-toolkit/shell";
import { legend, stackedBars, pageHead, pageTabs, section, dollars, muted, withTip } from "@brainbot/web-toolkit/soft";
import { button, table } from "@brainbot/web-toolkit/components";
import { api, type Feed, type Spending, type Txn } from "../api";
import { h, month, pct, shortMonth, usd0, usd2 } from "../fmt";
import { catColor } from "../cats";
import { txnRow } from "./transactions";
import { flowChart } from "./budget";

const TABS = [["#spending", "Overview"], ["#budget", "Budget"], ["#recurring", "Recurring"], ["#transactions", "Transactions"], ["#rules", "Rules"]] as const;
export const spendTabs = (on: string) => pageTabs("Spending pages", TABS, on);

/** Charts show the five biggest categories; the rest (and anything not sorted yet) fold into "Everything else". */
const TOP = 5;
const REST = "Everything else";
type Month = Spending["by_month"][number];
/** The month clicked on the chart, kept across re-renders (fixing a category re-mounts the page). */
let picked: string | null = null;
/** A category picked in that month's breakdown, so its list shows only those transactions. */
let pickedCat: string | null = null;
/** How many of its transactions are listed ("Show all" raises it), kept so a re-render doesn't shrink the list. */
let shownN = 25;
/** Rows re-sorted while a category is picked: they stay listed (dimmed, with their new category) instead of vanishing mid-sort. */
let kept = new Set<number>();
/** Monthly targets by category, so a month's breakdown can show "of $400" beside each. */
let caps = new Map<string, number>();
type Txns = Awaited<ReturnType<typeof api.transactions>>;
/** A month's spending transactions, the same ones its bar counts. */
function monthTxns(mon: string): Promise<Txns> {
  const [y, mo] = mon.split("-").map(Number);
  return api.transactions({ from: `${mon}-01`, to: new Date(y, mo, 0).toLocaleDateString("en-CA"), spending: "1", limit: "1000" });
}

/** Open the Transactions page with these filters (it reads them once). */
export function showTransactions(f: { category?: string; account?: string; period?: string; q?: string }) {
  try { sessionStorage.setItem("fn-txn-filter", JSON.stringify(f)); } catch { /* the page opens unfiltered */ }
  location.hash = "#transactions";
}

export const SpendingView = (): View => ({
  async mount(el) {
    // A live refresh (say, a category fixed below) re-mounts off-screen: load the open month's list first, so the swap doesn't jump.
    const [sp, feed, txns, plan] = await Promise.all([api.spending(13, "all"), api.feed(), picked ? monthTxns(picked) : null, api.plan()]);
    caps = new Map(plan.targets.filter((t) => t.period === "month").map((t) => [t.category, t.amount]));
    if (!sp.n) return el.replaceChildren(pageHead("Spending", "Where your money goes, from every cash and card account."), spendTabs("#spending"), empty(feed));
    if (!sp.by_month.some((m) => m.month === picked)) picked = null;
    const detail = h("div", {});
    el.replaceChildren(
      pageHead("Spending", "Where your money goes, less refunds. Card payments, moves between your own accounts and income don't count."),
      spendTabs("#spending"),
      section("Earned vs spent", h("p", { class: "fn-muted fn-note" }, "Paychecks and other income against everything spent. The number under each month is what was left, or how far short it fell."),
        flowChart(plan.flows)),
      byMonth(sp, chartKeys(sp), detail, txns),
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
function byMonth(sp: Spending, keys: string[], detail: HTMLElement, txns: Txns | null): HTMLElement {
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
    pickedCat = null;
    shownN = 25;
    kept = new Set();
    mark();
    if (picked) monthDetail(detail, m, true); else detail.replaceChildren();
  };
  chart.addEventListener("click", open);
  chart.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") open(e); });
  const m = sp.by_month.find((x) => x.month === picked);
  if (m) monthDetail(detail, m, false, txns);
  return section("By month", h("p", { class: "fn-muted fn-note" }, "Click a month to see where it went. The last bar is this month so far."), chart, legend(keys));
}

/** One month: a donut of every category, then the month's spending transactions; pick a category to see only its own. */
function monthDetail(box: HTMLElement, m: Month, scroll: boolean, txns: Txns | null = null) {
  const parts = Object.entries(m.by).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const sum = parts.reduce((s, [, v]) => s + v, 0);
  if (!parts.some(([c]) => c === pickedCat) && !kept.size) pickedCat = null;
  const items = parts.map(([c, v]) => {
    const b = h("button", { type: "button", class: "fn-month-cat" },
      h("i", { style: `background:${catColor(c)}` }), h("span", {}, c), h("strong", {}, usd0(v), caps.has(c) ? h("small", { class: "fn-muted" }, ` of ${usd0(caps.get(c))}`) : null), h("small", { class: "fn-muted" }, share(v / sum)));
    b.addEventListener("click", () => pick(c));
    return b;
  });
  const cats = h("ul", { class: "fn-month-cats", "aria-label": "Show only one category" }, ...items.map((b) => h("li", {}, b)));
  const ring = donut(parts, sum, m.total, (c) => pick(c));
  const head = h("div", { class: "fn-month-head" });
  const list = h("div", { class: "fn-month-txns" }, muted("Loading its transactions…"));
  const card = section(month(m.month), h("div", { class: "fn-month-split" }, ring, cats), head, list);
  box.replaceChildren(card);
  if (scroll) {
    const top = card.getBoundingClientRect().top;
    if (top > innerHeight - 200) scrollBy({ top: top - innerHeight * 0.3, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  let data = txns;
  function pick(c: string) { pickedCat = pickedCat === c ? null : c; shownN = 25; kept = new Set(); render(); } // the picked one again shows them all
  function render() {
    card.classList.toggle("fn-cat-picked", !!pickedCat);
    items.forEach((b, i) => { const on = parts[i][0] === pickedCat; b.classList.toggle("fn-on", on); b.setAttribute("aria-pressed", String(on)); });
    ring.querySelectorAll("circle").forEach((a, i) => a.classList.toggle("fn-on", parts[i][0] === pickedCat));
    if (!data) return;
    const inCat = (t: Txn) => (t.category ?? "Uncategorized") === pickedCat;
    const rows = pickedCat ? data.transactions.filter((t) => inCat(t) || kept.has(t.id)) : data.transactions;
    const left = pickedCat ? rows.filter(inCat) : rows;
    const n = rows.length, k = left.length, net = -left.reduce((s, t) => s + t.amount, 0);
    head.replaceChildren(pickedCat
      ? h("p", { class: "fn-muted fn-note" }, k ? `${pickedCat}: ${k} transaction${k === 1 ? "" : "s"}, ${usd2(net)}. ` : `No ${pickedCat} left this month. `,
        button({ label: "Show every category", onClick: () => pick(pickedCat!) }))
      : h("p", { class: "fn-muted fn-note" }, `${n} transaction${n === 1 ? "" : "s"}. Click a category to see only its transactions.`));
    const cats = data.categories;
    const tbl = table({ columns: ["Date", "Merchant", "Account", "Category", "Amount"], rows: rows.slice(0, shownN).map((t) => {
      const sorted = () => { if (pickedCat) kept.add(t.id); };
      const [, desc, account, tag, amount] = txnRow(t, cats, sorted);
      // A phone only has room for the merchant and amount: the date, account and category go under the merchant.
      (desc as HTMLElement).append(h("small", { class: "fn-muted fn-phone-only" }, `${dayOf(t.posted)}, ${t.account}`),
        h("div", { class: "fn-phone-only fn-month-tag" }, txnRow(t, cats, sorted)[3]));
      return [h("span", { class: "fn-nowrap" }, dayOf(t.posted)), desc, account, tag, amount];
    }) });
    tbl.classList.add("fn-month-table");
    if (pickedCat) tbl.querySelectorAll("tbody tr").forEach((tr, i) => tr.classList.toggle("fn-moved", !inCat(rows[i])));
    list.replaceChildren(n ? tbl : muted("No spending this month."),
      ...(n > shownN ? [h("div", { class: "fn-more" }, button({ label: `Show all (${n})`, onClick: () => { shownN = n; render(); } }))] : []));
  }
  render();
  if (!data) monthTxns(m.month).then((d) => {
    if (!card.isConnected) return;
    data = d;
    render();
  });
}

/** "Nov 30": the month is already in the card's title. */
const dayOf = (iso: string) => new Date(`${iso}T00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const share = (f: number) => (f < 0.005 ? "<1%" : pct(f));

/** A donut of the month's categories; hover, focus or tap a slice for its amount, click it to see only its transactions. */
function donut(parts: [string, number][], sum: number, total: number, pick: (c: string) => void): HTMLElement {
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
    svg.append(withTip(arc, () => [h("strong", {}, c), h("div", { class: "fn-tip-value" }, usd2(v)), h("div", { class: "fn-tip-sub" }, `${share(v / sum)} of the month`),
      h("p", { class: "fn-tip-note" }, "Click to see only these.")]));
    arc.addEventListener("click", () => pick(c));
    arc.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") pick(c); });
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
