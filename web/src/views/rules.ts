// Spending → Rules: text that sorts matching transactions into a category, past and future.
import type { View } from "@brainbot/web-toolkit/shell";
import { muted, pageHead, removeBtn, section } from "@brainbot/web-toolkit/soft";
import { button, table } from "@brainbot/web-toolkit/components";
import { api, send } from "../api";
import { h } from "../fmt";
import { spendTabs } from "./spending";
import { filterSelect } from "../dropdown";
import { catColor } from "../cats";

export const RulesView = (): View => ({
  async mount(el) {
    const [rules, { categories }] = await Promise.all([api.rules(), api.transactions({ limit: "1" })]);
    el.replaceChildren(
      pageHead("Rules", "Anything whose merchant or description contains the text gets the category, past and future. A category you pick by hand on one transaction always wins."),
      spendTabs("#rules"),
      rulesCard(rules, categories),
    );
  },
});

function rulesCard(rules: { id: number; pattern: string; category: string }[], categories: string[]): HTMLElement {
  const pattern = h("input", { class: "fn-input", placeholder: "Text to match, e.g. UBER EATS", "aria-label": "Pattern" }) as HTMLInputElement;
  let category = "";
  const cat = filterSelect({ items: categories.map((c) => ({ value: c, label: c, color: catColor(c) })), selected: [], search: true,
    all: "Choose a category", noun: "", aria: "Category for the rule", change: ([v]) => { category = v ?? ""; } });
  const add = button({ label: "Add rule", onClick: () => {
    if (!pattern.value.trim() || !category) return alert("Enter the text to match and choose a category.");
    send("POST", "/api/rules", { pattern: pattern.value, category }).catch((e) => alert(e.message));
  } });
  return section(`${rules.length} rule${rules.length === 1 ? "" : "s"}`,
    h("div", { class: "fn-txn-filters fn-rules-add" }, pattern, cat, add),
    rules.length ? table({
      columns: ["Contains", "Category", ""],
      rows: rules.map((r) => [r.pattern, h("span", { class: "fn-tag fn-tag-static", style: `--c:${catColor(r.category)}` }, r.category),
        removeBtn(`the rule "${r.pattern}"`, () => send("DELETE", `/api/rules/${r.id}`))]),
    }) : muted("No rules yet. Claude adds them as it sorts your transactions."));
}
