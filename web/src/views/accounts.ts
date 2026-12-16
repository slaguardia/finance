import type { View } from "@brainbot/web-toolkit/shell";
import { editable, legend, lineChart, muted, stackedBars, pageHead, pageTabs, removeBtn, section, splitBar, tile, tiles, type Tone, dollars } from "@brainbot/web-toolkit/soft";
import { button, table } from "@brainbot/web-toolkit/components";
import { api, send, type Account, type Breakdown, type Feed, type InvestActivity, type Txn } from "../api";
import { showTransactions } from "./spending";
import { catColor } from "../cats";
import { day, h, month, rate, shortMonth, todayIso, usd0, usd2, parseMoney } from "../fmt";
import { icon } from "../icons";
import { bankFeed, syncNow } from "./feed";

const KIND_LABEL: Record<string, string> = {
  cash: "Cash", investment: "Investments", retirement: "Retirement", health: "Health savings", insurance: "Insurance cash value", card: "Credit cards", loan: "Loans",
};
const KINDS = Object.keys(KIND_LABEL);
/** Each kind gets its own color and icon, so the groups read apart at a glance. */
export const KIND_TONE: Record<string, Tone> = { cash: "yes", investment: "link", retirement: "accent", health: "yes", insurance: "link", card: "maybe", loan: "no" };
export const KIND_ICON: Record<string, string> = { cash: "wallet", investment: "up", retirement: "piggy", health: "heart", insurance: "shield", card: "card", loan: "down" };

export const isDone = (a: Account) => !!a.closed || (a.kind === "loan" && a.balance === 0);
const sum = (as: Account[]) => as.reduce((s, a) => s + (a.balance ?? 0), 0);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
/** Accounts the bank feed updates every day. */
const linkedIds = (feed: Feed) => new Set(feed.accounts.filter((f) => f.account_id && !f.ignored).map((f) => f.account_id!));

const TABS = [["#accounts", "All accounts"], ["#accounts/banks", "Linked banks"], ["#accounts/manual", "Log by hand"]] as const;
const tabs = (on: string) => pageTabs("Account pages", TABS, on);

export const AccountsView = (): View => ({
  async mount(el) {
    const [accounts, feed] = await Promise.all([api.accounts(), api.feed()]);
    const open = accounts.filter((a) => !isDone(a));
    const kinds = KINDS.filter((k) => accounts.some((a) => a.kind === k));
    const linked = linkedIds(feed);
    el.replaceChildren(
      h("div", { class: "fn-head-row" }, pageHead("Accounts", "Everything you track. Tap a total or an account for its details, or a balance to correct it."), syncNow(feed)),
      tabs("#accounts"),
      feedNotice(feed),
      tiles(...kinds.map((k) => {
        const live = open.filter((a) => a.kind === k), late = live.filter((a) => a.overdue).length;
        const t = tile({
          label: k === "card" ? "Owed on cards" : k === "loan" ? "Left on loans" : KIND_LABEL[k],
          value: usd0(sum(live)), icon: icon(KIND_ICON[k]), tone: KIND_TONE[k],
          sub: plural(live.length, "account") + (late ? ` · ${late} to update` : ""),
        });
        // A tile opens its details: the account itself when there's one, the Debt page for loans, else its accounts below.
        const go = () => {
          if (live.length === 1) location.hash = `#account/${encodeURIComponent(live[0].id)}`;
          else if (k === "loan") location.hash = "#debt";
          else document.getElementById(`group-${k}`)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
        };
        t.classList.add("fn-tile-click");
        t.setAttribute("role", "link"); t.tabIndex = 0;
        t.setAttribute("aria-label", `${t.querySelector(".fn-tile-label")?.textContent ?? KIND_LABEL[k]}: ${usd0(sum(live))}, open`);
        t.addEventListener("click", go);
        t.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
        return t;
      })),
      ...kinds.map((k) => group(k, accounts.filter((a) => a.kind === k), linked)),
    );
  },
});

/** Accounts → Linked banks: the Plaid feed. */
export const BanksView = (): View => ({
  async mount(el) {
    const [accounts, feed] = await Promise.all([api.accounts(), api.feed()]);
    el.replaceChildren(
      h("div", { class: "fn-head-row" }, pageHead("Linked banks", "Banks Plaid updates every day. Match each of their accounts to one of yours."), syncNow(feed)),
      tabs("#accounts/banks"),
      ...bankFeed(feed, accounts));
  },
});

/** Accounts → Log by hand: balances for what the feed doesn't reach, and new accounts. */
export const ManualView = (): View => ({
  async mount(el) {
    const [accounts, feed] = await Promise.all([api.accounts(), api.feed()]);
    el.replaceChildren(
      pageHead("Log by hand", "For accounts Plaid doesn't update, like insurance cash value or a bank you haven't linked."),
      tabs("#accounts/manual"),
      logForm(accounts.filter((a) => !isDone(a)), linkedIds(feed)),
      addAccountForm());
  },
});

/** One line on All accounts when a linked bank needs something, pointing at Linked banks. */
function feedNotice(feed: Feed): HTMLElement | string {
  const signIn = feed.banks.filter((b) => b.sign_in).length;
  const failed = feed.banks.filter((b) => !b.sign_in && b.error).length;
  const loose = feed.accounts.filter((f) => !f.account_id && !f.ignored).length;
  const say = [signIn ? `${plural(signIn, "bank")} need${signIn === 1 ? "s" : ""} you to sign in again` : "",
    failed ? `${plural(failed, "bank")} didn't sync` : "",
    loose ? `${plural(loose, "linked account")} ${loose === 1 ? "isn't" : "aren't"} matched yet` : ""].filter(Boolean);
  if (!say.length) return "";
  const text = say.join(", ");
  return h("a", { class: "fn-notice", href: "#accounts/banks" }, icon("bolt", 16),
    h("span", {}, text[0].toUpperCase() + text.slice(1) + "."), h("strong", {}, "Open linked banks"));
}

/** One card per kind: a colored header with the group total, then a row per open account. */
function group(k: string, accounts: Account[], linked: Set<string>): HTMLElement {
  const live = accounts.filter((a) => !isDone(a)), done = accounts.filter(isDone);
  return h("section", { class: `fn-card fn-tone-${KIND_TONE[k]}`, id: `group-${k}` },
    h("div", { class: "fn-group-head" },
      h("span", { class: "fn-chip" }, icon(KIND_ICON[k], 18)),
      h("h2", {}, KIND_LABEL[k]),
      h("span", { class: "fn-group-total fn-num" }, usd2(sum(live)))),
    h("div", {}, ...live.map((a) => row(a, linked.has(a.id)))),
    done.length ? h("p", { class: "fn-done" }, icon("check", 14), k === "loan" ? "Paid off:" : "Closed:",
      ...done.map((a) => h("a", { href: `#account/${encodeURIComponent(a.id)}` }, a.name))) : null);
}

function row(a: Account, linked: boolean): HTMLElement {
  const meta = [a.institution, a.last4 ? `•••• ${a.last4}` : null, a.rate != null ? `${rate(a.rate)} rate` : null,
    a.as_of ? `as of ${day(a.as_of)}` : "no balance yet"].filter(Boolean).join(" · ");
  const el = h("div", { class: "fn-acct fn-acct-click" },
    h("span", { class: "fn-avatar" }, a.institution ? initials(a.institution) : icon(KIND_ICON[a.kind], 18)),
    h("div", { class: "fn-acct-main" },
      h("a", { href: `#account/${encodeURIComponent(a.id)}` }, a.name),
      h("small", {}, meta,
        linked ? h("span", { class: "fn-linked", title: "Plaid updates this balance every day" }, icon("bolt", 12), "Updated daily") : null,
        a.overdue ? h("span", { class: "fn-pill fn-pill-maybe fn-pill-sm" }, "Needs update") : null)),
    h("div", { class: "fn-acct-bal fn-num" }, a.as_of ? editable({
      value: a.balance, display: usd2(a.balance), type: "number",
      save: (v) => api.setBalance({ account_id: a.id, as_of: a.as_of!, balance: parseMoney(v) ?? 0 }),
    }) : muted("—")));
  // The whole row opens the account; the name stays the link for keyboards, and the balance stays click-to-edit.
  el.addEventListener("click", (e) => {
    const t = e.target as Element; // a balance swapped for its edit box is no longer on the page
    if (t.isConnected && !t.closest("a, button, input, select, .fn-acct-bal")) location.hash = `#account/${encodeURIComponent(a.id)}`;
  });
  return el;
}

const initials = (s: string) => s.split(/[\s-]+/).filter((w) => /^[a-z]/i.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

/** One date, one field per open account — how month-end balances get logged by hand.
 *  Accounts the feed updates sit folded away under the rest. */
function logForm(accounts: Account[], linked: Set<string>): HTMLElement {
  const date = h("input", { type: "date", class: "fn-input" });
  date.value = todayIso();
  const fields = [...accounts.filter((a) => !linked.has(a.id)), ...accounts.filter((a) => linked.has(a.id))].map((a) => {
    const input = h("input", { class: "fn-input", inputmode: "decimal", placeholder: a.balance != null ? usd0(a.balance) : "" });
    return { a, input };
  });
  const save = button({
    label: "Save balances", variant: "primary",
    onClick: async () => {
      try {
        const balances = fields.filter((f) => f.input.value.trim()).map((f) => ({
          account_id: f.a.id, as_of: date.value, balance: parseMoney(f.input.value)!,
        }));
        if (!balances.length) return alert("Enter at least one balance.");
        await send("PUT", "/api/balances", { balances });
      } catch (e) { alert((e as Error).message); }
    },
  });
  const field = (f: { a: Account; input: HTMLInputElement }) => h("label", { class: "fn-field" }, f.a.name, f.input);
  const auto = fields.filter((f) => linked.has(f.a.id));
  return section("Log balances",
    h("p", { class: "fn-muted fn-note" }, "Leave a field blank to skip that account. Placeholders show the last logged value."),
    h("label", { class: "fn-field" }, "As of ", date),
    h("div", { class: "fn-form-grid" }, ...fields.filter((f) => !linked.has(f.a.id)).map(field)),
    auto.length ? h("details", { class: "fn-auto" },
      h("summary", {}, `Accounts Plaid updates (${auto.length})`),
      h("p", { class: "fn-muted fn-note" }, "These come in every day on their own. Log one only to correct it."),
      h("div", { class: "fn-form-grid" }, ...auto.map(field))) : null,
    save);
}

function addAccountForm(): HTMLElement {
  const name = h("input", { class: "fn-input", placeholder: "e.g. Vanguard Brokerage" });
  const kind = h("select", { class: "fn-input" }, ...KINDS.map((k) => h("option", { value: k }, KIND_LABEL[k])));
  const inst = h("input", { class: "fn-input", placeholder: "Optional" });
  const add = button({
    label: "Add account", variant: "primary",
    onClick: () => {
      const n = name.value.trim();
      if (!n) return alert("Name it first.");
      const id = n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      send("POST", "/api/accounts", { id, name: n, kind: kind.value, institution: inst.value.trim() || null }).catch((e) => alert(e.message));
    },
  });
  return section("Add an account",
    h("p", { class: "fn-muted fn-note" }, "For something new to track. To bring in a bank's accounts automatically, link it on the Linked banks page instead."),
    h("div", { class: "fn-form-grid" },
      h("label", { class: "fn-field" }, "Name", name), h("label", { class: "fn-field" }, "Type", kind), h("label", { class: "fn-field" }, "Institution", inst)),
    add);
}

const SPLIT_TONES: Tone[] = ["accent", "link", "yes", "maybe", "no"];

/** One split bar per group (tax treatment, who put it in, funds), with any detail lines under it. */
function breakdownCard(b: Breakdown): HTMLElement {
  const groups = [...new Set(b.rows.map((r) => r.group))];
  const source = b.rows.find((r) => r.document)?.document;
  return section("Breakdown",
    h("p", { class: "fn-muted fn-note" }, `As of ${day(b.as_of)}${source ? ` · from ${source}` : ""}`),
    ...groups.map((g) => {
      const rows = b.rows.filter((r) => r.group === g);
      const details = rows.filter((r) => r.detail);
      return h("div", { class: "fn-breakdown" },
        h("h3", {}, g),
        splitBar(rows.map((r, i) => ({ label: r.label, value: r.amount, tone: SPLIT_TONES[i % SPLIT_TONES.length], text: usd2(r.amount) }))),
        details.length ? h("ul", { class: "fn-breakdown-notes" }, ...details.map((r) => h("li", {}, h("b", {}, r.label), " ", r.detail!))) : null);
    }));
}

export const AccountView = (): View => ({
  async mount(el) {
    const id = decodeURIComponent(location.hash.replace(/^#account\//, ""));
    const { account: a, balances, breakdown, activity } = await api.account(id);
    const spends = a.kind === "cash" || a.kind === "card";
    const recent = spends ? (await api.transactions({ account_id: a.id, limit: "10" })).transactions : [];
    const pts = [...balances].reverse();
    el.replaceChildren(
      pageHead(a.name, h("span", {}, `${KIND_LABEL[a.kind] ?? a.kind}${a.institution ? ` · ${a.institution}` : ""} · `, h("a", { href: "#accounts" }, "all accounts"))),
      section("History", pts.length ? lineChart(pts.map((b) => ({
        label: shortMonth(b.as_of), title: day(b.as_of), value: b.balance, t: Date.parse(b.as_of),
        notes: [b.rate != null ? `Rate ${rate(b.rate)}` : "", b.document ? `From ${b.document}` : "", b.note ?? ""].filter(Boolean),
      })), { format: dollars, height: 260, lowerIsBetter: a.kind === "loan" || a.kind === "card" }) : muted("No balances yet. Log one on Accounts → Log by hand, or send Claude a statement.")),
      ...(activity ? [contributionsCard(activity), activityCard(activity)] : []),
      ...(breakdown ? [breakdownCard(breakdown)] : []),
      ...(spends ? [recentCard(a, recent)] : []),
      section("Balances", table({
        columns: ["As of", "Balance", "Rate", "Note", "From document", ""],
        rows: balances.map((b) => [
          h("span", { class: "fn-nowrap" }, day(b.as_of)),
          editable({ value: b.balance, display: usd2(b.balance), type: "number",
            save: (v) => api.setBalance({ account_id: a.id, as_of: b.as_of, balance: parseMoney(v) ?? 0 }) }),
          editable({ value: b.rate, display: rate(b.rate), type: "number",
            save: (v) => api.setBalance({ account_id: a.id, as_of: b.as_of, balance: b.balance, rate: parseMoney(v) }) }),
          editable({ value: b.note ?? "", display: b.note || "Add note", type: "text", empty: !b.note,
            save: (v) => send("PUT", `/api/notes/${b.as_of}`, { note: v }) }),
          b.document ?? "",
          removeBtn(`the ${month(b.as_of)} balance`, () => send("DELETE", `/api/balances/${encodeURIComponent(a.id)}/${b.as_of}`)),
        ]),
      })),
      section("Details", h("div", { class: "fn-form-grid" },
        h("label", { class: "fn-field" }, "Name", editable({ value: a.name, display: a.name, save: (v) => send("PATCH", `/api/accounts/${a.id}`, { name: v }) })),
        h("label", { class: "fn-field" }, "Type", editable({ value: a.kind, display: KIND_LABEL[a.kind], type: "select",
          options: KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] })), save: (v) => send("PATCH", `/api/accounts/${a.id}`, { kind: v }) })),
        h("label", { class: "fn-field" }, "Institution", editable({ value: a.institution ?? "", display: a.institution || "—", save: (v) => send("PATCH", `/api/accounts/${a.id}`, { institution: v }) })),
        h("label", { class: "fn-field" }, "Status", editable({ value: String(a.closed), display: a.closed ? "Closed" : "Open", type: "select",
          options: [{ value: "0", label: "Open" }, { value: "1", label: "Closed" }], save: (v) => send("PATCH", `/api/accounts/${a.id}`, { closed: Number(v) }) })),
      )),
    );
  },
});

const WHO = ["You", "Employer match", "Employer contribution"];

/** What went into a retirement account: this year's totals, a bar per month, and a line per year. */
function contributionsCard(act: InvestActivity): HTMLElement {
  const year = todayIso().slice(0, 4);
  const y = act.years.find((r) => r.year === year);
  const g = act.growth;
  const months = act.months.slice(-24);
  const chart = stackedBars(months.map((m) => ({
    label: shortMonth(m.month), title: month(m.month), parts: { [WHO[0]]: m.you, [WHO[1]]: m.match, [WHO[2]]: m.employer },
  })), WHO, { format: dollars, height: 240 });
  return section("Contributions",
    h("p", { class: "fn-muted fn-note" }, `Every paycheck's contribution since ${day(act.since)}, from the bank feed.`),
    y ? tiles(
      tile({ label: `You put in (${year})`, value: usd0(y.you), tone: "accent", icon: icon("piggy") }),
      tile({ label: `Employer put in (${year})`, value: usd0(y.match + y.employer), tone: "link", icon: icon("up"),
        sub: `${usd0(y.match)} match, ${usd0(y.employer)} contribution` }),
      ...(g ? [tile({ label: "Growth this year", value: usd0(g.growth), tone: g.growth >= 0 ? "yes" : "no", icon: icon(g.growth >= 0 ? "up" : "down"),
        sub: `${usd0(g.start)} on ${day(g.from)} → ${usd0(g.now)} now, less ${usd0(g.contributed)} put in` })] : []),
    ) : "",
    chart, legend(WHO),
    table({
      columns: ["Year", "You", "Employer match", "Employer contribution", "Total", "Dividends"],
      rows: [...act.years].reverse().map((r) => [r.year + (r.year === year ? " so far" : r.year === act.since.slice(0, 4) && act.since.slice(5) !== "01-01" ? ` (from ${day(act.since)})` : ""), usd2(r.you), usd2(r.match), usd2(r.employer),
        h("strong", {}, usd2(r.you + r.match + r.employer)), r.dividends ? usd2(r.dividends) : "—"]),
    }));
}

/** Each paycheck, dividend and move between funds, newest first. */
function activityCard(act: InvestActivity): HTMLElement {
  const SHOW = 12;
  const line = (r: InvestActivity["activity"][number]): (string | Node)[] => {
    const what = r.kind === "contribution"
      ? h("div", { class: "fn-desc" }, h("strong", {}, "Contribution"),
        h("small", { class: "fn-muted" }, [r.you ? `You ${usd2(r.you)}` : "", r.match ? `match ${usd2(r.match)}` : "", r.employer ? `employer ${usd2(r.employer)}` : ""].filter(Boolean).join(", ")))
      : r.kind === "dividend" ? h("strong", {}, "Dividend")
      : h("div", { class: "fn-desc" }, h("strong", {}, "Moved between funds"), h("small", { class: "fn-muted" }, `${r.from!.join(", ")} → ${r.to!.join(", ")}`));
    return [h("span", { class: "fn-nowrap" }, day(r.date)), what, r.kind === "move" ? usd2(r.total) : h("span", { class: "fn-up" }, `+${usd2(r.total)}`)];
  };
  const body = h("div", {});
  const draw = (all: boolean) => body.replaceChildren(
    table({ columns: ["Date", "What", "Amount"], rows: act.activity.slice(0, all ? undefined : SHOW).map(line) }),
    !all && act.activity.length > SHOW ? h("div", { class: "fn-more" }, button({ label: `Show all (${act.activity.length})`, onClick: () => draw(true) })) : "");
  draw(false);
  return section("Activity", body);
}

/** The last few transactions on a cash or card account, with a way into all of them. */
function recentCard(a: Account, txns: Txn[]): HTMLElement {
  return section("Recent transactions",
    txns.length ? table({
      columns: ["Date", "Merchant", "Category", "Amount"],
      rows: txns.map((t) => [
        h("span", { class: "fn-nowrap" }, day(t.posted)),
        h("strong", {}, t.merchant),
        t.category ? h("span", { class: "fn-tag fn-tag-static", style: `--c:${catColor(t.category)}` }, t.category) : h("span", { class: "fn-tag fn-tag-static fn-tag-none" }, "Uncategorized"),
        t.amount > 0 ? h("span", { class: "fn-up" }, `+${usd2(t.amount)}`) : usd2(t.amount),
      ]),
    }) : muted("No transactions on this account yet."),
    h("div", { class: "fn-more" }, button({ label: "See all its transactions", onClick: () => showTransactions({ account: a.id, period: "all" }) })));
}
