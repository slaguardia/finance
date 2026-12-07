// Spending → Transactions: find any transaction and fix its category, one at a time or many at once.
import type { View } from "@brainbot/web-toolkit/shell";
import { muted, pageHead, removeBtn, section } from "@brainbot/web-toolkit/soft";
import { button, table } from "@brainbot/web-toolkit/components";
import { api, send, type Txn } from "../api";
import { day, h, todayIso, usd0, usd2 } from "../fmt";
import { spendTabs } from "./spending";

const PERIODS = [["30d", "Last 30 days"], ["month", "This month"], ["last", "Last month"], ["90d", "Last 90 days"], ["12m", "Last 12 months"], ["all", "All time"]] as const;
const NONE = "__none"; // the "Uncategorized" choice in the category filter

type Filter = { q: string; category: string; account: string; period: string; group: string };
/** Kept across re-renders (every save re-mounts the page), so a relabel doesn't reset what you were looking at. */
const START: Filter = { q: "", category: "", account: "", period: "90d", group: "" };
let filter: Filter = { ...START };
let shown = 50;

/** Another page (the Overview's category list) can hand over filters to open with. */
function takeHandoff() {
  try {
    const raw = sessionStorage.getItem("fn-txn-filter");
    if (!raw) return;
    sessionStorage.removeItem("fn-txn-filter");
    filter = { ...START, ...JSON.parse(raw) };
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
    default: return {};
  }
}

export const TransactionsView = (): View => ({
  async mount(el) {
    takeHandoff();
    const [accounts, rules, { categories, groups }] = await Promise.all([api.accounts(), api.rules(), api.transactions({ limit: "1" })]);
    const money = accounts.filter((a) => (a.kind === "cash" || a.kind === "card") && !a.closed);
    const list = h("div", {});
    const opt = (value: string, label: string, on: string) => h("option", { value, ...(value === on ? { selected: "" } : {}) }, label);

    const q = h("input", { class: "fn-input", type: "search", placeholder: "Search merchant or description", "aria-label": "Search", value: filter.q });
    const cat = h("select", { class: "fn-input", "aria-label": "Category" },
      opt("", "All categories", filter.category), opt(NONE, "Uncategorized", filter.category), ...categories.map((c) => opt(c, c, filter.category)));
    const acct = h("select", { class: "fn-input", "aria-label": "Account" },
      opt("", "All accounts", filter.account), opt("cards", "All cards", filter.account), ...money.map((a) => opt(a.id, a.name, filter.account)));
    const per = h("select", { class: "fn-input", "aria-label": "Period" }, ...PERIODS.map(([v, l]) => opt(v, l, filter.period)));
    const grp = h("select", { class: "fn-input", "aria-label": "Group" }, opt("", "All groups", filter.group), ...groups.map((g) => opt(g, g, filter.group)));

    const load = () => renderList(list, categories, groups);
    const reset = () => { filter = { q: q.value.trim(), category: cat.value, account: acct.value, period: per.value, group: grp.value }; shown = 50; load(); };
    let timer = 0;
    q.addEventListener("input", () => { clearTimeout(timer); timer = window.setTimeout(reset, 250); });
    for (const s of [cat, acct, per, grp]) s.addEventListener("change", reset);

    el.replaceChildren(
      pageHead("Transactions", "Every cash and card transaction. Fix a category by clicking it, or tick several to sort them together or put them in a group, like a trip."),
      spendTabs("#transactions"),
      h("section", { class: "fn-card fn-txns" }, h("div", { class: "fn-txn-filters" }, q, cat, acct, per, groups.length ? grp : null), list),
      rulesCard(rules, categories),
    );
    await load();
  },
});

async function renderList(list: HTMLElement, categories: string[], groups: string[]) {
  const f: Record<string, string> = { limit: String(shown + 1), ...range(filter.period) as Record<string, string> };
  if (filter.q) f.q = filter.q;
  if (filter.category === NONE) f.uncategorized = "1"; else if (filter.category) f.category = filter.category;
  if (filter.account) f.account_id = filter.account;
  if (filter.group) f.group = filter.group;
  const { transactions: rows, summary } = await api.transactions(f);
  const page = rows.slice(0, shown);
  const picked = new Set<number>();

  const count = h("strong", {});
  const to = h("select", { class: "fn-input", "aria-label": "New category" },
    h("option", { value: "" }, "Choose a category"), ...categories.map((c) => h("option", { value: c }, c)), h("option", { value: NONE }, "Back to automatic"));
  const apply = button({ label: "Sort", variant: "primary", onClick: async () => {
    if (!to.value || !picked.size) return;
    await send("POST", "/api/transactions/categorize", { ids: [...picked], category: to.value === NONE ? "" : to.value }).catch((e) => alert(e.message));
  } });
  const name = h("input", { class: "fn-input", list: "fn-group-names", placeholder: "Group, e.g. Portugal trip", "aria-label": "Group name" });
  const names = h("datalist", { id: "fn-group-names" }, ...groups.map((g) => h("option", { value: g })));
  const group = (g: string) => send("POST", "/api/transactions/group", { ids: [...picked], group: g }).catch((e) => alert(e.message));
  const put = button({ label: "Add to group", variant: "primary", onClick: () => { if (name.value.trim() && picked.size) group(name.value.trim()); } });
  const out = button({ label: "Remove from group", onClick: () => { if (picked.size) group(""); } });
  const bar = h("div", { class: "fn-bulk", role: "region", "aria-label": "Change selected transactions", hidden: "" },
    h("div", { class: "fn-bulk-row" }, count, to, apply, button({ label: "Clear", onClick: () => { picked.clear(); boxes.forEach((b) => (b.checked = false)); sync(); } })),
    h("div", { class: "fn-bulk-row" }, name, names, put, ...(groups.length ? [out] : [])));

  const boxes: HTMLInputElement[] = [];
  const all = h("input", { type: "checkbox", class: "fn-check", "aria-label": "Select all shown" }) as HTMLInputElement;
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
  const more = rows.length > shown ? h("div", { class: "fn-more" }, button({ label: `Show more (${(n - shown).toLocaleString()} left)`, onClick: () => { shown += 200; renderList(list, categories, groups); } })) : null;
  list.replaceChildren(line, bar, page.length ? tbl : muted("No transactions match."), ...(more ? [more] : []));
  sync();
}

function txnRow(t: Txn, categories: string[]): (string | Node)[] {
  const options = [{ value: "", label: "Uncategorized (automatic)" }, ...[...new Set([...categories, ...(t.category ? [t.category] : [])])].map((c) => ({ value: c, label: c }))];
  return [
    h("span", { class: "fn-nowrap" }, day(t.posted)),
    h("div", { class: "fn-desc" }, h("strong", {}, t.merchant), t.merchant !== t.description ? h("small", { class: "fn-muted" }, t.description) : null,
      t.group_name ? h("span", { class: "fn-grouptag" }, t.group_name) : null),
    t.account,
    categorySelect(t, options),
    t.amount > 0 ? h("span", { class: "fn-up" }, `+${usd2(t.amount)}`) : usd2(t.amount),
  ];
}

/** One click opens the list and picking saves (the toolkit's click-to-edit takes two clicks for a select). */
function categorySelect(t: Txn, options: { value: string; label: string }[]): HTMLElement {
  const sel = h("select", { class: `fn-catsel${t.category ? "" : " fn-catsel-none"}`, "aria-label": `Category for ${t.merchant}, ${day(t.posted)}` },
    ...options.map((o) => h("option", { value: o.value, ...(o.value === (t.category ?? "") ? { selected: "" } : {}) }, o.value ? o.label : "Uncategorized"))) as HTMLSelectElement;
  sel.addEventListener("change", async () => {
    sel.disabled = true;
    await send("PATCH", `/api/transactions/${t.id}`, { category: sel.value || null }).catch((e) => alert(e.message));
    sel.disabled = false;
    sel.blur(); // live refresh waits while a field has focus
  });
  return sel;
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
