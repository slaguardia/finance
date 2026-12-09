// Spending → Budget: how take-home splits into bills, everyday targets, yearly pots and what's left to save,
// then this month's and this year's spending against each target. Also the earned-vs-spent chart and the
// plan bar, which the Spending overview and the home page show too.
import type { View } from "@brainbot/web-toolkit/shell";
import { editable, muted, pageHead, removeBtn, section, splitBar, withTip } from "@brainbot/web-toolkit/soft";
import { button } from "@brainbot/web-toolkit/components";
import { api, send, type Plan, type Target } from "../api";
import { h, month, parseMoney, shortMonth, usd0 } from "../fmt";
import { catColor } from "../cats";
import { spendTabs } from "./spending";

export const BudgetView = (): View => ({
  async mount(el) {
    const [p, cats] = await Promise.all([api.plan(), api.transactions({ limit: "1" }).then((d) => d.categories)]);
    const monthly = p.targets.filter((t) => t.period === "month"), yearly = p.targets.filter((t) => t.period === "year");
    el.replaceChildren(
      pageHead("Budget", "What you mean to spend, and what's left to save once bills, everyday spending and yearly pots are covered."),
      spendTabs("#budget"),
      section("Each month's take-home", planBar(p), h("p", { class: "fn-muted fn-note fn-plan-note" }, planSentence(p))),
      section(`${month(p.today)} so far`,
        h("p", { class: "fn-muted fn-note" }, monthly.length
          ? `${usd0(p.this_month.everyday_spent)} of ${usd0(p.everyday)} spent on everyday categories. The line on each bar is where an even pace would be today.`
          : "No monthly targets yet. Add one below, like Groceries at $400 a month."),
        ...monthly.map((t) => targetRow(t, p.month_pace))),
      section(`Yearly pots, ${p.today.slice(0, 4)}`,
        h("p", { class: "fn-muted fn-note" }, yearly.length
          ? `For what comes in lumps. Setting aside ${usd0(p.pots)} a month covers them over the year.`
          : "No yearly pots yet. Add one below for what comes in lumps, like Travel or Gifts."),
        ...yearly.map((t) => targetRow(t, p.year_pace))),
      addTarget(cats.filter((c) => c !== "Transfer" && c !== "Income" && !p.targets.some((t) => t.category === c))),
    );
  },
});

/** Take-home split into bills, everyday targets, a twelfth of the pots, and what's left to save. */
export function planBar(p: Plan): HTMLElement {
  return splitBar([
    { label: "Bills", value: p.bills, tone: "maybe", text: usd0(p.bills) },
    { label: "Everyday targets", value: p.everyday, tone: "link", text: usd0(p.everyday) },
    { label: "Yearly pots", value: p.pots, tone: "accent", text: usd0(p.pots) },
    { label: p.left >= 0 ? "Left to save" : "Short", value: Math.max(p.left, 0), tone: p.left >= 0 ? "yes" : "no", text: usd0(Math.abs(p.left)) },
  ]);
}

export const planSentence = (p: Plan) => {
  const covers = `${usd0(p.take_home)} take-home covers ${usd0(p.bills)} of bills, ${usd0(p.everyday)} of everyday targets and ${usd0(p.pots)} toward yearly pots`;
  return p.left >= 0 ? `${covers}, leaving ${usd0(p.left)} a month to save.` : `${covers} only if you find ${usd0(-p.left)} more a month. Lower a target to make room.`;
};

/** Where spending stands against an amount, with a tick where an even pace would be today. */
export function paceBar(spent: number, amount: number, pace: number): { track: HTMLElement; status: string; tone: string } {
  const frac = amount > 0 ? spent / amount : spent > 0 ? Infinity : 0, ahead = spent - amount * pace;
  const tone = spent > amount ? "no" : frac > pace + 0.1 ? "maybe" : "yes";
  const status = spent > amount ? `${usd0(spent - amount)} over` : tone === "maybe" ? `${usd0(ahead)} ahead of pace` : `${usd0(amount - spent)} left`;
  const bar = h("span", { class: `fn-bg-${tone}` });
  bar.style.width = `${Math.min(100, frac * 100)}%`;
  const tick = h("i", { class: "fn-pace", "aria-hidden": "true" });
  tick.style.left = `${Math.min(pace, 1) * 100}%`;
  return { track: h("div", { class: "fn-progress-track fn-pace-track" }, bar, tick), status, tone };
}

function targetRow(t: Target, pace: number): HTMLElement {
  const { track, status, tone } = paceBar(t.spent, t.amount, pace);
  const amount = editable({ value: t.amount, display: usd0(t.amount), type: "number",
    save: (v) => { const n = parseMoney(v); return n == null ? Promise.reject(new Error("Enter an amount")) : send("PUT", "/api/targets", { category: t.category, amount: n, period: t.period }); } });
  return h("div", { class: "fn-target" },
    h("div", { class: "fn-target-head" },
      h("span", { class: "fn-target-name" }, h("i", { style: `background:${catColor(t.category)}` }), t.category),
      h("span", { class: "fn-num" }, `${usd0(t.spent)} of `, amount),
      removeBtn(`the ${t.category} target`, () => send("DELETE", `/api/targets/${encodeURIComponent(t.category)}`))),
    track,
    h("small", { class: `fn-target-status fn-status-${tone}` }, status));
}

function addTarget(cats: string[]): HTMLElement {
  const cat = h("select", { class: "fn-input", "aria-label": "Category" }, ...cats.map((c) => h("option", { value: c }, c)));
  const amt = h("input", { class: "fn-input", inputmode: "decimal", placeholder: "$400", "aria-label": "Amount" }) as HTMLInputElement;
  const per = h("select", { class: "fn-input", "aria-label": "How often" }, h("option", { value: "month" }, "a month"), h("option", { value: "year" }, "a year (a pot)"));
  const add = () => {
    let n: number | null;
    try { n = parseMoney(amt.value); } catch (e) { return alert((e as Error).message); }
    if (n == null) return amt.focus();
    send("PUT", "/api/targets", { category: cat.value, amount: n, period: per.value }).catch((e) => alert(e.message));
  };
  amt.addEventListener("keydown", (e) => { if (e.key === "Enter") add(); });
  return section("Add a target", cats.length
    ? h("div", { class: "fn-target-add" }, cat, amt, per, button({ label: "Add target", variant: "primary", onClick: add }))
    : muted("Every category has a target."));
}

/** "+$1.2k" / "−$640": short enough to sit under a month's bars. */
const net = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + (Math.abs(n) >= 1000 ? `$${(Math.abs(n) / 1000).toFixed(1)}k` : `$${Math.round(Math.abs(n))}`);

/** Earned and spent side by side for each month, with what was left (or short) underneath. */
export function flowChart(flows: Plan["flows"]): HTMLElement {
  const max = Math.max(...flows.flatMap((f) => [f.earned, f.spent]), 1);
  const bar = (v: number, cls: string) => { const b = h("span", { class: `fn-flow-bar ${cls}` }); b.style.height = `${(v / max) * 100}%`; return b; };
  const cols = flows.map((f, i) => {
    const d = f.earned - f.spent, now = i === flows.length - 1;
    const col = h("div", { class: "fn-flow-col", tabindex: "0", "aria-label": `${month(f.month)}: earned ${usd0(f.earned)}, spent ${usd0(f.spent)}` },
      h("div", { class: "fn-flow-bars" }, bar(f.earned, "fn-bg-yes"), bar(f.spent, "fn-bg-maybe")),
      h("span", { class: "fn-flow-label" }, shortMonth(f.month)),
      h("b", { class: `fn-flow-net ${d >= 0 ? "fn-up" : "fn-down"}` }, net(d)));
    return withTip(col, () => [h("strong", {}, month(f.month) + (now ? " so far" : "")),
      h("div", { class: "fn-tip-parts" }, h("i", { class: "fn-bg-yes" }), h("span", {}, "Earned"), h("b", {}, usd0(f.earned)),
        h("i", { class: "fn-bg-maybe" }), h("span", {}, "Spent"), h("b", {}, usd0(f.spent))),
      h("div", { class: `fn-tip-sub ${d >= 0 ? "fn-up" : "fn-down"}` }, d >= 0 ? `${usd0(d)} left over` : `${usd0(-d)} more out than in`)]);
  });
  const legend = h("div", { class: "fn-legend" }, h("span", {}, h("i", { class: "fn-bg-yes" }), "Earned"), h("span", {}, h("i", { class: "fn-bg-maybe" }), "Spent"));
  return h("div", {}, h("div", { class: "fn-flow" }, ...cols), legend);
}
