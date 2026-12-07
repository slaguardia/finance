// Spending → Transactions: find any transaction and fix its category, one at a time or many at once.
import type { View } from "@brainbot/web-toolkit/shell";
import { muted, pageHead, removeBtn, section } from "@brainbot/web-toolkit/soft";
import { button, table } from "@brainbot/web-toolkit/components";
import { api, send, type Txn } from "../api";
import { day, h, month, todayIso, usd0, usd2 } from "../fmt";
import { spendTabs } from "./spending";
import { categoryTag, filterSelect, type Item } from "../dropdown";
import { catColor } from "../cats";

const PERIODS: Item[] = [["30d", "Last 30 days"], ["month", "This month"], ["last", "Last month"], ["90d", "Last 90 days"], ["12m", "Last 12 months"], ["all", "All time"]]
  .map(([value, label]) => ({ value, label }));
const NONE = "__none"; // "Uncategorized" in the category filter

type Filter = { q: string; category: string[]; account: string[]; period: string };
/** Kept across re-renders (every save re-mounts the page), so a relabel doesn't reset what you were looking at. */
const START: Filter = { q: "", category: [], account: [], period: "90d" };
let filter: Filter = { ...START };
let shown = 50;

/** Another page (a month clicked on the Overview chart) can hand over filters to open with. */
function takeHandoff() {
  try {
    const raw = sessionStorage.getItem("fn-txn-filter");
    if (!raw) return;
    sessionStorage.removeItem("fn-txn-filter");
    const f = JSON.parse(raw);
    const arr = (v: unknown) => (Array.isArray(v) ? v : v ? [v] : []).map(String);
    filter = { ...START, ...f, category: arr(f.category), account: arr(f.account) };
    shown = 50;
  } catch { /* open with the last filters */ }
}

function range(period: string): { from?: string; to?: string } {
  const [y, m, d] = todayIso().split("-").map(Number);
  const iso = (dt: Date) => dt.toLocaleDateString("en-CA");
  switch (period) {
    case "30d": return { from: iso(new Date(y, m - 1, d - 30)) };
    case "90d": return { from: iso(new Date(y, m - 1, d - 90)) };
    case "12m": return { from: iso(new Date(y - 1, m - 1, d)) };
    case "month": return { from: iso(new Date(y, m - 1, 1)) };
    case "last": return { from: iso(new Date(y, m - 2, 1)), to: iso(new Date(y, m - 1, 0)) };
    default: {
      const one = period.match(/^(\d{4})-(\d{2})$/); // a month handed over from the Overview
      return one ? { from: `${period}-01`, to: iso(new Date(Number(one[1]), Number(one[2]), 0)) } : {};
    }
  }
}

/** The query for the current filters; categories and accounts repeat for each one picked. */
function query(): URLSearchParams {
  const p = new URLSearchParams({ limit: String(shown + 1) });
  for (const [k, v] of Object.entries(range(filter.period))) if (v) p.set(k, v);
  if (filter.q) p.set("q", filter.q);
  for (const c of filter.category) p.append("category", c);
  for (const a of filter.account) p.append("account_id", a);
  return p;
}

export const TransactionsView = (): View => ({
  async mount(el) {
    takeHandoff();
    // One round trip: the list itself brings the category names.
    const [accounts, rules, first] = await Promise.all([api.accounts(), api.rules(), api.transactions(query())]);
    const categories = first.categories;
    const money = accounts.filter((a) => (a.kind === "cash" || a.kind === "card") && !a.closed);
    const list = h("div", {});
    const reload = () => { shown = 50; api.transactions(query()).then((d) => draw(list, d, categories)); };

    const q = h("input", { class: "fn-input", type: "search", placeholder: "Search merchant or description", "aria-label": "Search", value: filter.q }) as HTMLInputElement;
    let timer = 0;
    q.addEventListener("input", () => { clearTimeout(timer); timer = window.setTimeout(() => { filter.q = q.value.trim(); reload(); }, 250); });
    const cat = filterSelect({ items: [{ value: NONE, label: "Uncategorized", color: "var(--maybe)" }, ...categories.map((c) => ({ value: c, label: c, color: catColor(c) }))],
      selected: filter.category, multi: true, search: true, all: "All categories", noun: "categories", aria: "Categories",
      change: (v) => { filter.category = v; reload(); } });
    const acct = filterSelect({ items: [{ value: "cards", label: "All cards" }, ...money.map((a) => ({ value: a.id, label: a.name }))],
      selected: filter.account, multi: true, all: "All accounts", noun: "accounts", aria: "Accounts",
      change: (v) => { filter.account = v; reload(); } });
    const periods = /^\d{4}-\d{2}$/.test(filter.period) ? [...PERIODS, { value: filter.period, label: month(filter.period) }] : PERIODS;
    const per = filterSelect({ items: periods, selected: [filter.period], all: "All time", noun: "", aria: "Period",
      change: ([v]) => { filter.period = v ?? "all"; reload(); } });

    el.replaceChildren(
      pageHead("Transactions", "Every cash and card transaction. Fix a category by clicking it, or tick several to sort them together. Type a new name in the list to make your own category, like a trip."),
      spendTabs("#transactions"),
      h("section", { class: "fn-card fn-txns" }, h("div", { class: "fn-txn-filters" }, q, cat, acct, per), list),
      rulesCard(rules, categories),
    );
    draw(list, first, categories);
  },
});

function draw(list: HTMLElement, data: Awaited<ReturnType<typeof api.transactions>>, categories: string[]) {
  const { transactions: rows, summary } = data;
  const page = rows.slice(0, shown);
  const picked = new Set<number>();

  const count = h("strong", {});
  const sortAs = categoryTag({ current: null, categories, color: catColor, label: "Sort as…", aria: "Sort the selected transactions",
    pick: (c) => send("POST", "/api/transactions/categorize", { ids: [...picked], category: c ?? "" }) });
  const boxes: HTMLInputElement[] = [];
  const all = h("input", { type: "checkbox", class: "fn-check", "aria-label": "Select all shown" }) as HTMLInputElement;
  const bar = h("div", { class: "fn-bulk", role: "region", "aria-label": "Change selected transactions", hidden: "" },
    h("div", { class: "fn-bulk-row" }, count, sortAs, button({ label: "Clear", onClick: () => { picked.clear(); boxes.forEach((b) => (b.checked = false)); sync(); } })));
  const sync = () => {
    bar.hidden = !picked.size;
    count.textContent = `${picked.size} selected`;
    all.checked = picked.size > 0 && picked.size === page.length;
    all.indeterminate = picked.size > 0 && picked.size < page.length;
  };
  all.addEventListener("change", () => {
    page.forEach((t, i) => { boxes[i].checked = all.checked; if (all.checked) picked.add(t.id); else picked.delete(t.id); });
    sync();
  });

  const tbl = table({
    columns: ["", "Date", "Merchant", "Account", "Category", "Amount"],
    rows: page.map((t) => {
      const box = h("input", { type: "checkbox", class: "fn-check", "aria-label": `Select ${t.merchant}, ${day(t.posted)}` }) as HTMLInputElement;
      box.addEventListener("change", () => { if (box.checked) picked.add(t.id); else picked.delete(t.id); sync(); });
      boxes.push(box);
      return [box, ...txnRow(t, categories)];
    }),
  });
  tbl.querySelector("th")?.append(all);
  tbl.classList.add("fn-txn-table");

  const n = summary.count;
  const line = h("p", { class: "fn-muted fn-note fn-txn-sum" }, n
    ? `${n.toLocaleString()} transaction${n === 1 ? "" : "s"}: ${usd0(summary.out)} out, ${usd0(summary.in)} in.`
    : "");
  const more = rows.length > shown ? h("div", { class: "fn-more" }, button({ label: `Show more (${(n - shown).toLocaleString()} left)`,
    onClick: () => { shown += 200; api.transactions(query()).then((d) => draw(list, d, categories)); } })) : null;
  list.replaceChildren(line, bar, page.length ? tbl : muted("No transactions match."), ...(more ? [more] : []));
  sync();
}

function txnRow(t: Txn, categories: string[]): (string | Node)[] {
  return [
    h("span", { class: "fn-nowrap" }, day(t.posted)),
    h("div", { class: "fn-desc" }, h("strong", {}, t.merchant), t.merchant !== t.description ? h("small", { class: "fn-muted" }, t.description) : null),
    t.account,
    categoryTag({ current: t.category, categories, color: catColor, aria: `Category for ${t.merchant}, ${day(t.posted)}`,
      pick: (c) => send("PATCH", `/api/transactions/${t.id}`, { category: c }) }),
    t.amount > 0 ? h("span", { class: "fn-up" }, `+${usd2(t.amount)}`) : usd2(t.amount),
  ];
}

function rulesCard(rules: { id: number; pattern: string; category: string }[], categories: string[]): HTMLElement {
  const pattern = h("input", { class: "fn-input", placeholder: "Text to match, e.g. UBER EATS", "aria-label": "Pattern" }) as HTMLInputElement;
  let category = "";
  const cat = filterSelect({ items: categories.map((c) => ({ value: c, label: c, color: catColor(c) })), selected: [], search: true,
    all: "Choose a category", noun: "", aria: "Category for the rule", change: ([v]) => { category = v ?? ""; } });
  const add = button({ label: "Add rule", onClick: () => {
    if (!pattern.value.trim() || !category) return alert("Enter the text to match and choose a category.");
    send("POST", "/api/rules", { pattern: pattern.value, category }).catch((e) => alert(e.message));
  } });
  return section("Sorting rules",
    h("p", { class: "fn-muted fn-note" }, "Anything whose merchant or description contains the text gets the category, past and future. A category you pick by hand on one transaction always wins."),
    rules.length ? table({
      columns: ["Contains", "Category", ""],
      rows: rules.map((r) => [r.pattern, h("span", { class: "fn-tag fn-tag-static", style: `--c:${catColor(r.category)}` }, r.category),
        removeBtn(`the rule "${r.pattern}"`, () => send("DELETE", `/api/rules/${r.id}`))]),
    }) : muted("No rules yet. Claude adds them as it sorts your transactions."),
    h("div", { class: "fn-txn-filters fn-rules-add" }, pattern, cat, add));
}
