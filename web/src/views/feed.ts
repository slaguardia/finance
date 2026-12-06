// The bank feed card on the Accounts page: save the Plaid keys, link banks
// through Plaid Link, match each feed account to one of ours, sync, remove.
import { button, table } from "@brainbot/web-toolkit/components";
import { muted, removeBtn, section } from "@brainbot/web-toolkit/soft";
import { send, type Account, type BankKind, type Feed, type FeedBank } from "../api";
import { day, h, usd2 } from "../fmt";
import { icon } from "../icons";

const DASHBOARD = "https://dashboard.plaid.com/signup";
const KINDS: { value: BankKind; label: string; brings: string }[] = [
  { value: "bank", label: "Bank account or credit card", brings: "Balances and transactions" },
  { value: "loan", label: "Student loan", brings: "Balances" },
  { value: "investment", label: "Retirement, HSA or investment account", brings: "Balances" },
];

export function feedCard(feed: Feed, accounts: Account[]): HTMLElement {
  const title = h("span", {}, icon("bolt", 16), " Bank feed");
  if (!feed.ready) return section(title,
    h("p", { class: "fn-muted fn-note" }, "Pulls every balance and transaction once a day through Plaid, so you don't download statements. " +
      "It's read-only: this app never sees your bank passwords, and you can cut a bank off any time. Plaid's free plan covers 10 bank connections."),
    h("ol", { class: "fn-steps" },
      h("li", {}, "Sign up at the ", h("a", { href: DASHBOARD, target: "_blank", rel: "noopener" }, "Plaid Dashboard"), " (it's free)."),
      h("li", {}, "Under Developers → Keys, copy your client ID and the Production secret."),
      h("li", {}, "Paste both here, then add each bank. Do it from a computer: some banks open their sign-in in a pop-up.")),
    keysForm());

  const loose = feed.accounts.filter((f) => !f.account_id && !f.ignored).length;
  const sync = button({ label: "Sync now", onClick: async () => {
    sync.disabled = true;
    try { await send("POST", "/api/feed/sync"); } catch (e) { alert((e as Error).message); sync.disabled = false; }
  } });
  const off = button({ label: "Disconnect", variant: "danger", onClick: () => {
    if (!confirm("Disconnect the bank feed? Every bank is unlinked at Plaid and the keys are forgotten. Nothing already logged is removed. Plaid's free connections you've used don't come back.")) return;
    send("DELETE", "/api/feed").catch((e) => alert(e.message));
  } });
  const left = feed.connections_free - feed.connections_used;
  return section(title,
    h("p", { class: "fn-muted fn-note" },
      feed.connected ? `Last synced ${feed.last_sync_at ? day(feed.last_sync_at) : "never"} · syncs once a day. ` : "Keys saved. Add your first bank below. ",
      `${feed.connections_used} of Plaid's ${feed.connections_free} free connections used; removing a bank doesn't give its connection back.`,
      loose ? ` ${loose} account${loose === 1 ? " isn't" : "s aren't"} matched yet: pick what each one is below, then Sync now to pull its history.` : ""),
    feed.last_error ? h("p", { class: "fn-warn" }, feed.last_error) : null,
    feed.banks.length ? table({ columns: ["Bank", "Brings in", "", ""], rows: feed.banks.map(bankRow) }) : null,
    left > 0 ? addBank() : h("p", { class: "fn-muted fn-note" }, "All free connections are used. Another bank needs a paid Plaid plan."),
    feed.accounts.length ? table({
      columns: ["At the bank", "Balance", "Is this account", ""],
      rows: feed.accounts.map((f) => [
        h("div", { class: "fn-desc" }, h("strong", {}, f.name), f.org ? h("small", { class: "fn-muted" }, f.org) : null),
        h("span", { class: "fn-num" }, `${usd2(f.balance)}${f.balance_date ? ` · ${day(f.balance_date)}` : ""}`),
        matchSelect(f.feed_id, f.account_id, !!f.ignored, accounts),
        f.error ? h("span", { class: "fn-pill fn-pill-maybe fn-pill-sm", title: f.error }, "Needs sign-in") : "",
      ]),
    }) : feed.connected ? muted("Plaid hasn't reported any accounts yet. Sync now to check again.") : null,
    feed.connected ? h("div", { class: "fn-row" }, sync, off) : h("div", { class: "fn-row" }, off));
}

function bankRow(b: FeedBank): (string | Node)[] {
  const status = b.sign_in
    ? h("span", { class: "fn-row" }, h("span", { class: "fn-pill fn-pill-maybe fn-pill-sm", title: b.error ?? "" }, "Needs sign-in"),
        button({ label: "Sign in again", onClick: () => openLink(b.kind, b.item_id) }))
    : b.error ? h("span", { class: "fn-pill fn-pill-maybe fn-pill-sm", title: b.error }, "Didn't sync")
    : !b.history_done ? muted("Plaid is still gathering its history; it comes in on its own") : "";
  return [
    h("strong", {}, b.institution),
    KINDS.find((k) => k.value === b.kind)?.brings ?? "",
    status,
    removeBtn(`${b.institution} from the bank feed (its connection doesn't come back)`, () => send("DELETE", `/api/feed/banks/${encodeURIComponent(b.item_id)}`)),
  ];
}

function addBank(): HTMLElement {
  const kind = h("select", { class: "fn-input", "aria-label": "What are you adding?" }, ...KINDS.map((k) => h("option", { value: k.value }, k.label)));
  const go = button({ label: "Add a bank", variant: "primary", onClick: () => openLink(kind.value as BankKind) });
  return h("div", { class: "fn-copyrow" }, kind, go);
}

function keysForm(): HTMLElement {
  const id = h("input", { class: "fn-input", placeholder: "Client ID", "aria-label": "Plaid client ID", autocomplete: "off" });
  const secret = h("input", { class: "fn-input", type: "password", placeholder: "Production secret", "aria-label": "Plaid Production secret", autocomplete: "off" });
  const go = button({ label: "Save keys", variant: "primary", onClick: async () => {
    if (!id.value.trim()) return id.focus();
    if (!secret.value.trim()) return secret.focus();
    go.disabled = true;
    try { await send("PUT", "/api/feed/keys", { client_id: id.value, secret: secret.value }); } catch (e) { alert((e as Error).message); go.disabled = false; }
  } });
  return h("div", { class: "fn-copyrow" }, id, secret, go);
}

// Plaid Link must load from Plaid's own CDN (it can't be bundled).
type LinkHandler = { open(): void; destroy(): void };
type LinkMeta = { institution: { name: string } | null };
declare global {
  interface Window { Plaid?: { create(o: { token: string; onSuccess(publicToken: string, meta: LinkMeta): void; onExit(): void }): LinkHandler } }
}
let loading: Promise<void> | null = null;
const loadLink = () => loading ??= new Promise<void>((ok, bad) => {
  const s = h("script", { src: "https://cdn.plaid.com/link/v2/stable/link-initialize.js" });
  s.onload = () => ok();
  s.onerror = () => { loading = null; s.remove(); bad(new Error("Couldn't load Plaid. Check your connection and try again.")); };
  document.head.append(s);
});

/** Open Plaid Link to add a bank, or (with item_id) to sign in to one again. */
async function openLink(kind: BankKind, item_id?: string): Promise<void> {
  try {
    const [{ link_token }] = await Promise.all([send<{ link_token: string }>("POST", "/api/feed/link-token", { kind, item_id }), loadLink()]);
    const link = window.Plaid!.create({
      token: link_token,
      onSuccess: (public_token, meta) => {
        link.destroy();
        (item_id ? send("POST", "/api/feed/sync") : send("POST", "/api/feed/banks", { public_token, institution: meta.institution?.name ?? "", kind }))
          .catch((e) => alert(e.message));
      },
      onExit: () => link.destroy(),
    });
    link.open();
  } catch (e) { alert((e as Error).message); }
}

/** What a feed account is: one of ours, or not tracked. */
function matchSelect(feedId: string, current: string | null, ignored: boolean, accounts: Account[]): HTMLElement {
  const sel = h("select", { class: "fn-input", "aria-label": "Match to account" },
    h("option", { value: "" }, "Pick an account…"), h("option", { value: "__ignore" }, "Don't track this"),
    ...accounts.filter((a) => !a.closed).map((a) => h("option", { value: a.id }, `${a.name}${a.last4 ? ` ••${a.last4}` : ""}`)));
  sel.value = ignored ? "__ignore" : current ?? "";
  sel.addEventListener("change", () => send("PATCH", `/api/feed/accounts/${encodeURIComponent(feedId)}`,
    sel.value === "__ignore" ? { ignored: true, account_id: null } : { account_id: sel.value || null, ignored: false }).catch((e) => alert(e.message)));
  return sel;
}
