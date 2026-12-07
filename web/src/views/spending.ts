// Spending → Overview: where the money goes, month by month, for every card, one card or everything.
import type { View } from "@brainbot/web-toolkit/shell";
import { icon } from "../icons";
import { legend, stackedBars, pageHead, pageTabs, section, tile, tiles, dollars } from "@brainbot/web-toolkit/soft";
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
  async mount(host) {
    // The shell mounts into a scratch element and then moves its children, so re-render into a node we keep.
    const el = h("div");
    host.replaceChildren(el);
    const render = async () => {
      const scope = store.get("fn-spend-scope", "cards");
      const [sp, feed] = await Promise.all([api.spending(13, scope), api.feed()]);
      if (!sp.n) return el.replaceChildren(pageHead("Spending", "Where your money goes, from every cash and card account."), spendTabs("#spending"), empty(feed));
      const full = sp.by_month.slice(0, -1), now = sp.by_month[sp.by_month.length - 1], last = full[full.length - 1];
      const avg = full.length ? full.reduce((s, m) => s + m.total, 0) / full.length : 0;
      const usual = full.slice(-3).reduce((s, m) => s + m.total, 0) / Math.max(full.slice(-3).length, 1);
      const keys = chartKeys(sp);
      el.replaceChildren(
        pageHead("Spending", "Where your money goes, less refunds. Card payments, moves between your own accounts and income don't count."),
        spendTabs("#spending"),
        controls(sp, scope, render),
        tiles(
          tile({ label: `${month(now.month)} so far`, value: usd0(now.total), icon: icon("receipt"), tone: "accent", sub: `usually ${usd0(usual)} a month` }),
          tile({ label: month(last.month), value: usd0(last.total), icon: icon("calendar"), tone: last.total > avg * 1.15 ? "maybe" : "link",
            sub: `${signed(last.total - avg)} vs your average` }),
          tile({ label: "Average month", value: usd0(avg), icon: icon("coins"), tone: "yes", sub: `over the last ${full.length} months` }),
        ),
        byMonth(sp, keys, scope),
      );
    };
    await render();
  },
});

/** Which accounts: every card, one card, or everything. */
function controls(sp: Spending, scope: string, render: () => Promise<unknown>): HTMLElement {
  const cards = sp.accounts.filter((a) => a.kind === "card");
  const opts = [{ id: "cards", name: "All cards" }, ...cards, { id: "all", name: "Everything" }];
  return h("div", { class: "fn-controls fn-spend-controls" }, h("div", { class: "fn-seg", role: "group", "aria-label": "Accounts to include" }, ...opts.map((o) => {
    const b = h("button", { type: "button", class: `fn-seg-btn${o.id === scope ? " fn-seg-on" : ""}`, "aria-pressed": String(o.id === scope) }, o.name);
    b.addEventListener("click", () => { store.set("fn-spend-scope", o.id); render(); });
    return b;
  })));
}

/** The five biggest categories over the year get the chart colors; everything else shares the neutral one. */
function chartKeys(sp: Spending): string[] {
  const sum = new Map<string, number>();
  for (const m of sp.by_month) for (const [k, v] of Object.entries(m.by)) sum.set(k, (sum.get(k) ?? 0) + v);
  const all = [...sum].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const named = all.filter((c) => c !== "Other" && c !== "Uncategorized");
  return all.length > TOP ? [...named.slice(0, TOP), REST] : named;
}
function byMonth(sp: Spending, keys: string[], scope: string): HTMLElement {
  const groups = sp.by_month.map((m) => {
    const parts: Record<string, number> = {};
    for (const [k, v] of Object.entries(m.by)) {
      const key = keys.includes(k) ? k : REST;
      if (v > 0) parts[key] = (parts[key] ?? 0) + v;
    }
    return { label: shortMonth(m.month), title: month(m.month), parts };
  });
  // The toolkit chart draws one focusable .fn-hit per month, in order; a click (or Enter) opens that month's transactions.
  const chart = stackedBars(groups, keys, { format: dollars, lowerIsBetter: true, height: 380 });
  chart.classList.add("fn-pickable");
  const open = (e: Event) => {
    const hit = (e.target as Element).closest(".fn-hit");
    const m = hit && sp.by_month[[...chart.querySelectorAll(".fn-hit")].indexOf(hit)];
    if (m) showTransactions({ period: m.month, account: scope === "all" ? "" : scope });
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
