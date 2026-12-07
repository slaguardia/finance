// Spending → Overview: where the money goes, for every card, one card or everything, with rent in or out.
import type { View } from "@brainbot/web-toolkit/shell";
import { icon } from "../icons";
import { legend, stackedBars, muted, pageHead, pageTabs, section, tile, tiles, dollars, SERIES } from "@brainbot/web-toolkit/soft";
import { table } from "@brainbot/web-toolkit/components";
import { api, type Feed, type Spending } from "../api";
import { h, month, shortMonth, signed, usd0 } from "../fmt";

const TABS = [["#spending", "Overview"], ["#recurring", "Recurring"], ["#transactions", "Transactions"]] as const;
export const spendTabs = (on: string) => pageTabs("Spending pages", TABS, on);

/** Charts show the five biggest categories; the rest (and anything not sorted yet) fold into "Everything else". */
const TOP = 5;
const REST = "Everything else";

const store = {
  get: (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode: the choice just isn't kept */ } },
};

/** Open the Transactions page with these filters (it reads them once). */
export function showTransactions(f: { category?: string; account?: string; period?: string; q?: string }) {
  try { sessionStorage.setItem("fn-txn-filter", JSON.stringify(f)); } catch { /* the page opens unfiltered */ }
  location.hash = "#transactions";
}

export const SpendingView = (): View => ({
  async mount(el) {
    const render = async () => {
      const scope = store.get("fn-spend-scope", "cards"), rent = store.get("fn-spend-rent", "0") === "1";
      const [sp, feed] = await Promise.all([api.spending(13, scope, rent), api.feed()]);
      if (!sp.n) return el.replaceChildren(pageHead("Spending", "Where your money goes, from every cash and card account."), spendTabs("#spending"), empty(feed));
      const full = sp.by_month.slice(0, -1), now = sp.by_month[sp.by_month.length - 1], last = full[full.length - 1];
      const avg = full.length ? full.reduce((s, m) => s + m.total, 0) / full.length : 0;
      const usual = full.slice(-3).reduce((s, m) => s + m.total, 0) / Math.max(full.slice(-3).length, 1);
      const keys = chartKeys(sp);
      el.replaceChildren(
        pageHead("Spending", "Where your money goes, less refunds. Card payments, moves between your own accounts and income don't count."),
        spendTabs("#spending"),
        controls(sp, scope, rent, render),
        tiles(
          tile({ label: `${month(now.month)} so far`, value: usd0(now.total), icon: icon("receipt"), tone: "accent", sub: `usually ${usd0(usual)} a month` }),
          tile({ label: month(last.month), value: usd0(last.total), icon: icon("calendar"), tone: last.total > avg * 1.15 ? "maybe" : "link",
            sub: `${signed(last.total - avg)} vs your average` }),
          tile({ label: "Average month", value: usd0(avg), icon: icon("coins"), tone: "yes", sub: `over the last ${full.length} months` }),
        ),
        ledger(sp, keys, scope),
        byMonth(sp, keys),
        thisMonth(sp),
        topMerchants(sp),
      );
    };
    await render();
  },
});

/** Which accounts (every card, one card, or everything) and whether rent counts. */
function controls(sp: Spending, scope: string, rent: boolean, render: () => Promise<unknown>): HTMLElement {
  const cards = sp.accounts.filter((a) => a.kind === "card");
  const opts = [{ id: "cards", name: "All cards" }, ...cards, { id: "all", name: "Everything" }];
  const seg = h("div", { class: "fn-seg", role: "group", "aria-label": "Accounts to include" }, ...opts.map((o) => {
    const b = h("button", { type: "button", class: `fn-seg-btn${o.id === scope ? " fn-seg-on" : ""}`, "aria-pressed": String(o.id === scope) }, o.name);
    b.addEventListener("click", () => { store.set("fn-spend-scope", o.id); render(); });
    return b;
  }));
  const r = h("button", { type: "button", class: `fn-seg-btn fn-toggle${rent ? " fn-seg-on" : ""}`, "aria-pressed": String(rent) }, icon(rent ? "check" : "plus", 14), "Rent");
  r.addEventListener("click", () => { store.set("fn-spend-rent", rent ? "0" : "1"); render(); });
  return h("div", { class: "fn-controls fn-spend-controls" }, seg, h("div", { class: "fn-seg" }, r),
    h("small", { class: "fn-muted" }, rent ? "Rent is included." : "Rent is left out; it's on the Recurring page."));
}

/** The five biggest categories over the year get the chart colors; everything else shares the neutral one. */
function chartKeys(sp: Spending): string[] {
  const named = sp.categories.map((c) => c.category).filter((c) => c !== "Other" && c !== "Uncategorized");
  return sp.categories.length > TOP ? [...named.slice(0, TOP), REST] : named;
}
const colorOf = (keys: string[], k: string) => SERIES[(keys.includes(k) ? keys.indexOf(k) : keys.indexOf(REST)) % SERIES.length];

/** Where it goes over the last twelve months: one row per category, its share as a bar, its biggest merchants. */
function ledger(sp: Spending, keys: string[], scope: string): HTMLElement {
  const rows = sp.categories.filter((c) => c.category !== "Uncategorized");
  const loose = sp.categories.find((c) => c.category === "Uncategorized");
  const max = Math.max(...rows.map((c) => c.spent), 1);
  const period = `${shortMonth(sp.year[0])} – ${shortMonth(sp.year[sp.year.length - 1])}`;
  return section("Where it goes",
    h("p", { class: "fn-muted fn-note" }, `The last 12 full months (${period}), biggest first. Click a category to see its transactions.`),
    h("ol", { class: "fn-ledger" }, ...rows.map((c) => {
      const b = h("button", { type: "button", class: "fn-ledger-row", style: `--c:${colorOf(keys, c.category)};--w:${(c.spent / max) * 100}%` },
        h("span", { class: "fn-ledger-name" }, h("span", { class: "fn-dot", "aria-hidden": "true" }), h("strong", {}, c.category),
          h("small", {}, c.top.map((m) => m.merchant).join(", "))),
        h("span", { class: "fn-ledger-bar", "aria-hidden": "true" }, h("i")),
        h("span", { class: "fn-ledger-num fn-num" }, h("strong", {}, `${usd0(c.monthly)}/mo`), h("small", {}, `${usd0(c.spent)} a year, ${Math.round(c.share * 100)}%`)));
      b.addEventListener("click", () => showTransactions({ category: c.category, account: scope === "all" ? "" : scope, period: "12m" }));
      return h("li", {}, b);
    })),
    loose ? h("p", { class: "fn-muted fn-note fn-ledger-foot" }, `${usd0(loose.spent)} isn't sorted yet and isn't in the list. `,
      Object.assign(h("button", { type: "button", class: "fn-linkbtn" }, "Sort it"), { onclick: () => showTransactions({ category: "__none", account: scope === "all" ? "" : scope, period: "12m" }) })) : null);
}

function byMonth(sp: Spending, keys: string[]): HTMLElement {
  const groups = sp.by_month.map((m) => {
    const parts: Record<string, number> = {};
    for (const [k, v] of Object.entries(m.by)) {
      const key = keys.includes(k) ? k : REST;
      if (v > 0) parts[key] = (parts[key] ?? 0) + v;
    }
    return { label: shortMonth(m.month), title: month(m.month), parts };
  });
  return section("By month", h("p", { class: "fn-muted fn-note" }, "The last bar is this month so far."),
    stackedBars(groups, keys, { format: dollars, lowerIsBetter: true }), legend(keys));
}

function thisMonth(sp: Spending): HTMLElement {
  const rows = sp.this_month.filter((c) => (c.spent || c.typical) && c.category !== "Uncategorized");
  return section(`${month(sp.months[sp.months.length - 1])} so far`,
    h("p", { class: "fn-muted fn-note" }, "Each category against the average of the three months before."),
    table({
      columns: ["Category", "So far", "Usually", ""],
      rows: rows.map((c) => {
        const d = c.typical == null ? null : c.spent - c.typical;
        return [c.category, usd0(c.spent), c.typical == null ? "—" : usd0(c.typical),
          d == null || Math.abs(d) < 1 ? "" : h("span", { class: d > 0 ? "fn-down" : "fn-up" }, `${signed(d)} vs usual`)];
      }),
    }));
}

function topMerchants(sp: Spending): HTMLElement {
  return section("Top merchants, last 90 days", sp.top_merchants.length ? table({
    columns: ["Merchant", "Category", "Times", "Spent"],
    rows: sp.top_merchants.map((m) => [m.merchant, m.category ?? muted("Not sorted"), String(m.count), usd0(m.spent)]),
  }) : muted("No spending in the last 90 days."));
}

function empty(feed: Feed): HTMLElement {
  return section("No transactions yet",
    h("p", { class: "fn-muted" }, feed.connected
      ? "The bank feed is connected. Match its accounts on the Linked banks page and the next sync brings in their transactions."
      : "Link your banks and every cash and card transaction shows up here, sorted by category."),
    h("a", { class: "tk-btn", href: "#accounts/banks" }, "Open linked banks"));
}
