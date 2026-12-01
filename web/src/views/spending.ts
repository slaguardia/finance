import type { View } from "@brainbot/web-toolkit/shell";
import { icon } from "../icons";
import { withSectionMap, editable, legend, stackedBars, muted, pageHead, removeBtn, section, tile, tiles, dollars } from "@brainbot/web-toolkit/soft";
import { button, table } from "@brainbot/web-toolkit/components";
import { api, send, type Feed, type Spending, type Txn } from "../api";
import { day, h, month, shortMonth, signed, usd0, usd2 } from "../fmt";

/** Charts show the biggest categories; the rest fold into "Everything else". */
const TOP = 6;

export const SpendingView = (): View => ({
  async mount(el) {
    const [sp, feed, { categories }, rules] = await Promise.all([api.spending(6), api.feed(), api.transactions({ limit: "1" }), api.rules()]);
    if (!sp.n) {
      el.replaceChildren(pageHead("Spending", "Where your money goes, from every cash and card account."), empty(feed));
      return;
    }
    const now = sp.by_month[sp.by_month.length - 1];
    const before = sp.by_month.slice(-4, -1);
    const typical = before.length ? before.reduce((s, m) => s + m.total, 0) / before.length : null;
    el.replaceChildren(
      pageHead("Spending", "Everything that left your cash and card accounts, less refunds. Card payments and transfers between your own accounts don't count, and neither does income."),
      tiles(
        tile({ label: `Spent in ${month(now.month)}`, value: usd0(now.total), icon: icon("receipt"), tone: "accent",
          sub: typical == null ? "so far" : `so far · usually ${usd0(typical)} a month` }),
        tile({ label: "Uncategorized", value: String(sp.uncategorized ?? 0), icon: icon("list"), tone: sp.uncategorized ? "maybe" : "yes",
          sub: sp.uncategorized ? "Claude sorts these at your next check-in" : "Every transaction has a category" }),
        tile({ label: "Bank feed", value: feed.connected ? (feed.last_error ? "Needs you" : "On") : "Off", icon: icon("bolt"), tone: !feed.connected || feed.last_error ? "maybe" : "yes",
          sub: feed.connected ? (feed.last_error ?? `Synced ${day(feed.last_sync_at)}`) : "Connect it on the Accounts page" }),
      ),
      ...withSectionMap([
        thisMonth(sp),
        byMonth(sp),
        repeating(sp),
        topMerchants(sp),
        transactions(categories),
        rulesCard(rules, categories),
      ], "Spending sections"),
    );
  },
});

function empty(feed: Feed): HTMLElement {
  return section("No transactions yet",
    h("p", { class: "fn-muted" }, feed.connected
      ? "The bank feed is connected. Match its accounts on the Accounts page and the next sync brings in their transactions."
      : "Connect the bank feed on the Accounts page and every cash and card transaction shows up here, sorted by category."),
    h("a", { class: "tk-btn", href: "#accounts" }, "Go to Accounts"));
}

function thisMonth(sp: Spending): HTMLElement {
  const rows = sp.this_month.filter((c) => c.spent || c.typical);
  return section(`${month(sp.months[sp.months.length - 1])} by category`,
    h("p", { class: "fn-muted fn-note" }, "So far this month, against the average of the three months before it."),
    table({
      columns: ["Category", "So far", "Usually", ""],
      rows: rows.map((c) => {
        const d = c.typical == null ? null : c.spent - c.typical;
        return [c.category, usd0(c.spent), c.typical == null ? "—" : usd0(c.typical),
          d == null || Math.abs(d) < 1 ? "" : h("span", { class: d > 0 ? "fn-down" : "fn-up" }, `${signed(d)} vs usual`)];
      }),
    }));
}

function byMonth(sp: Spending): HTMLElement {
  const totals = new Map<string, number>();
  for (const m of sp.by_month) for (const [k, v] of Object.entries(m.by)) totals.set(k, (totals.get(k) ?? 0) + v);
  const ranked = [...totals.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const keys = ranked.length > TOP + 1 ? [...ranked.slice(0, TOP), "Everything else"] : ranked;
  const groups = sp.by_month.map((m) => {
    const parts: Record<string, number> = {};
    for (const [k, v] of Object.entries(m.by)) {
      const key = keys.includes(k) ? k : "Everything else";
      if (v > 0) parts[key] = (parts[key] ?? 0) + v;
    }
    return { label: shortMonth(m.month), title: month(m.month), parts };
  });
  return section("By month", stackedBars(groups, keys, { format: dollars, lowerIsBetter: true }), legend(keys));
}

function repeating(sp: Spending): HTMLElement {
  const missing = sp.repeating.filter((r) => !r.in_budget).length;
  return section("Repeating charges",
    h("p", { class: "fn-muted fn-note" }, missing
      ? `Charged at a steady amount in at least 3 of the last 4 months. ${missing} ${missing === 1 ? "isn't" : "aren't"} in your Budget yet: forgotten subscriptions show up here.`
      : "Charged at a steady amount in at least 3 of the last 4 months."),
    sp.repeating.length ? table({
      columns: ["Merchant", "Usually", "Months", "Last", ""],
      rows: sp.repeating.map((r) => [r.merchant, usd2(r.typical), `${r.months} of 4`, h("span", { class: "fn-nowrap" }, day(r.last)),
        r.in_budget ? h("span", { class: "fn-pill fn-pill-yes fn-pill-sm" }, "In budget") : h("span", { class: "fn-pill fn-pill-maybe fn-pill-sm" }, "Not in budget")]),
    }) : muted("Nothing repeats yet. This needs a few months of transactions."));
}

function topMerchants(sp: Spending): HTMLElement {
  return section("Top merchants, last 90 days", sp.top_merchants.length ? table({
    columns: ["Merchant", "Category", "Times", "Spent"],
    rows: sp.top_merchants.map((m) => [m.merchant, m.category ?? muted("Uncategorized"), String(m.count), usd0(m.spent)]),
  }) : muted("No spending in the last 90 days. The bank feed fills this in as transactions arrive."));
}

/** A searchable list; filters refetch just this card. */
function transactions(categories: string[]): HTMLElement {
  const q = h("input", { class: "fn-input", type: "search", placeholder: "Search merchant or description", "aria-label": "Search" });
  const cat = h("select", { class: "fn-input", "aria-label": "Category" },
    h("option", { value: "" }, "All categories"), h("option", { value: "__none" }, "Uncategorized"),
    ...categories.map((c) => h("option", { value: c }, c)));
  const body = h("div", {});
  let shown = 50;
  const load = async () => {
    const f: Record<string, string> = { limit: String(shown + 1) };
    if (q.value.trim()) f.q = q.value.trim();
    if (cat.value === "__none") f.uncategorized = "1"; else if (cat.value) f.category = cat.value;
    const { transactions: rows } = await api.transactions(f);
    const more = rows.length > shown ? button({ label: "Show more", onClick: () => { shown += 200; load(); } }) : null;
    body.replaceChildren(rows.length ? table({
      columns: ["Date", "Merchant", "Account", "Category", "Amount"],
      rows: rows.slice(0, shown).map((t) => txnRow(t, categories)),
    }) : muted("No transactions match."), ...(more ? [h("div", { class: "fn-more" }, more)] : []));
  };
  let timer = 0;
  const reset = () => { shown = 50; load(); };
  q.addEventListener("input", () => { clearTimeout(timer); timer = window.setTimeout(reset, 250); });
  cat.addEventListener("change", reset);
  load();
  const card = section("Transactions", h("div", { class: "fn-txn-filters" }, q, cat), body);
  card.classList.add("fn-txns");
  return card;
}

function txnRow(t: Txn, categories: string[]): (string | Node)[] {
  const options = [{ value: "", label: "Uncategorized (automatic)" }, ...[...new Set([...categories, ...(t.category ? [t.category] : [])])].map((c) => ({ value: c, label: c }))];
  return [
    h("span", { class: "fn-nowrap" }, day(t.posted)),
    h("div", { class: "fn-desc" }, h("strong", {}, t.merchant), t.merchant !== t.description ? h("small", { class: "fn-muted" }, t.description) : null),
    t.account,
    editable({ value: t.category ?? "", display: t.category ?? "Uncategorized", type: "select", options, missing: !t.category,
      save: (v) => send("PATCH", `/api/transactions/${t.id}`, { category: v || null }) }),
    t.amount > 0 ? h("span", { class: "fn-up" }, `+${usd2(t.amount)}`) : usd2(t.amount),
  ];
}

function rulesCard(rules: { id: number; pattern: string; category: string }[], categories: string[]): HTMLElement {
  const pattern = h("input", { class: "fn-input", placeholder: "Text to match, e.g. UBER EATS", "aria-label": "Pattern" });
  const cat = h("select", { class: "fn-input", "aria-label": "Category" }, ...categories.map((c) => h("option", { value: c }, c)));
  const add = button({ label: "Add rule", onClick: () => send("POST", "/api/rules", { pattern: pattern.value, category: cat.value }).catch((e) => alert(e.message)) });
  return section("Sorting rules",
    h("p", { class: "fn-muted fn-note" }, "Anything whose merchant or description contains the text gets the category, past and future. A category you pick by hand on one transaction always wins."),
    rules.length ? table({
      columns: ["Contains", "Category", ""],
      rows: rules.map((r) => [r.pattern, r.category, removeBtn(`the rule "${r.pattern}"`, () => send("DELETE", `/api/rules/${r.id}`))]),
    }) : muted("No rules yet. Claude adds them as it sorts your transactions."),
    h("div", { class: "fn-txn-filters" }, pattern, cat, add));
}
