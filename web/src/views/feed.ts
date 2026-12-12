// The Linked banks page (Accounts → Linked banks): save the Plaid keys, then one card per
// bank with its accounts to match, the ten free connections as slots, and adding a bank.
import { button } from "@brainbot/web-toolkit/components";
import { removeBtn } from "@brainbot/web-toolkit/soft";
import { send, type Account, type BankKind, type Feed, type FeedAccount, type FeedBank } from "../api";
import { day, h, usd2 } from "../fmt";
import { icon } from "../icons";

const DASHBOARD = "https://dashboard.plaid.com/signup";
const KINDS: { value: BankKind; label: string; examples: string; brings: string; icon: string; tone: string }[] = [
  { value: "bank", label: "Bank account or credit card", examples: "Checking, savings and cards", brings: "Balances and transactions", icon: "wallet", tone: "yes" },
  { value: "loan", label: "Loans", examples: "Student loans and mortgages. A car loan at your bank or credit union comes in with that bank instead", brings: "Balances", icon: "down", tone: "no" },
  { value: "investment", label: "Retirement, HSA or investments", examples: "401(k), IRA, HSA, brokerage", brings: "Balances", icon: "piggy", tone: "accent" },
  { value: "balance", label: "Balance only", examples: "For one the others can't find, like a HealthEquity HSA", brings: "Balances", icon: "coins", tone: "link" },
];
const kindOf = (k: BankKind) => KINDS.find((x) => x.value === k) ?? KINDS[0];
const initials = (s: string) => s.split(/[\s-]+/).filter((w) => /^[a-z]/i.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
/** "Univest - Personal" → "Univest": the name people call the bank. */
const shortName = (s: string) => s.split(" - ")[0];
const bankColor = (b: FeedBank) => b.color && /^#[0-9a-f]{6}$/i.test(b.color) ? `--bank:${b.color};` : "";

/** The bank's own logo from Plaid on a light plate, or its initials in its brand color. */
function mark(b: FeedBank): HTMLElement {
  return h("span", { class: `fn-mark${b.logo ? " fn-mark-logo" : ""}`, "aria-hidden": "true" },
    b.logo ? h("img", { src: `/api/feed/banks/${encodeURIComponent(b.item_id)}/logo`, alt: "", loading: "lazy" }) : initials(shortName(b.institution)));
}

/** Everything below the page head: setup until the keys are saved, then the banks. */
export function bankFeed(feed: Feed, accounts: Account[]): HTMLElement[] {
  if (!feed.ready) return [setup()];
  const left = feed.connections_free - feed.connections_used;
  return [
    slots(feed),
    ...feed.banks.map((b) => bankCard(b, feed.accounts.filter((f) => f.org === b.institution), accounts)),
    left > 0 ? addBank(left) : h("section", { class: "fn-card" }, h("h2", {}, "Add a bank"),
      h("p", { class: "fn-muted" }, "All ten free connections are used. Another bank needs a paid Plaid plan; until then, log its balances by hand.")),
    turnOff(),
  ];
}

/** The ten free connections as slots: one per linked bank, hatched for a removed one, dashed for free. */
function slots(feed: Feed): HTMLElement {
  const removed = Math.max(0, feed.connections_used - feed.banks.length);
  const free = Math.max(0, feed.connections_free - feed.connections_used);
  let i = 0;
  const slot = (cls: string, title: string, body: (Node | string)[] = [], style = "") =>
    h("li", { class: `fn-slot ${cls}`, title, style: `--i:${i++};${style}` }, ...body, h("span", { class: "fn-sr" }, title));
  return h("section", { class: "fn-card fn-plaid" },
    h("div", { class: "fn-plaid-head" },
      h("div", {},
        h("h2", {}, `${feed.connections_used} of ${feed.connections_free} connections used`),
        h("p", { class: "fn-muted" }, "Plaid's free plan gives you ten, ever. Removing a bank doesn't give its connection back, so when one stops syncing, use Sign in again."))),
    feed.last_error ? h("p", { class: "fn-warn" }, feed.last_error) : null,
    h("ul", { class: "fn-slots", "aria-label": "Plaid connections" },
      ...feed.banks.map((b) => slot("fn-slot-on", b.institution, [mark(b), h("span", { class: "fn-slot-name", "aria-hidden": "true" }, shortName(b.institution))], bankColor(b))),
      ...Array.from({ length: removed }, () => slot("fn-slot-gone", "Used by a bank you removed")),
      ...Array.from({ length: free }, () => slot("fn-slot-free", "Free"))));
}

/** When the banks last synced and a button to sync now, for the top of the Accounts pages. The feed also syncs on its own every morning. */
export function syncNow(feed: Feed): HTMLElement | null {
  if (!feed.connected) return null;
  const sync = button({ label: "Sync now", onClick: async () => {
    sync.disabled = true;
    sync.textContent = "Syncing…";
    try { await send("POST", "/api/feed/sync"); } catch (e) { alert((e as Error).message); sync.disabled = false; sync.textContent = "Sync now"; }
  } });
  return h("div", { class: "fn-sync" },
    h("small", { class: "fn-muted" }, feed.last_sync_at ? `Synced ${day(feed.last_sync_at)}` : "Not synced yet", h("br"), "Syncs on its own every morning"), sync);
}

/** One linked bank: what it brings, how it's doing, and each of its accounts to match. */
function bankCard(b: FeedBank, rows: FeedAccount[], accounts: Account[]): HTMLElement {
  const k = kindOf(b.kind);
  const status = b.sign_in ? h("span", { class: "fn-pill fn-pill-maybe fn-pill-sm", title: b.error ?? "" }, "Needs sign-in")
    : b.error ? h("span", { class: "fn-pill fn-pill-maybe fn-pill-sm", title: b.error }, "Didn't sync")
    : !b.history_done ? h("span", {}, "Gathering history, it comes in on its own")
    : h("span", {}, `Linked ${day(b.added_at)}`);
  const loose = rows.filter((f) => !f.account_id && !f.ignored).length;
  return h("section", { class: "fn-card fn-bank", style: bankColor(b) },
    h("div", { class: "fn-bank-head" },
      mark(b),
      h("div", { class: "fn-bank-name" },
        h("h2", {}, b.institution),
        h("small", {}, h("span", {}, k.brings), status)),
      removeBtn(`${b.institution} (its connection doesn't come back)`, () => send("DELETE", `/api/feed/banks/${encodeURIComponent(b.item_id)}`))),
    b.sign_in ? h("div", { class: "fn-signin" },
      h("span", {}, `${b.institution} wants you to sign in again before it shares anything new. This keeps the same connection.`),
      button({ label: "Sign in again", variant: "primary", onClick: () => openLink(b.kind, b.item_id) })) : null,
    loose ? h("p", { class: "fn-bank-hint" }, `Pick which of your accounts ${loose === 1 ? "this one is" : "these are"}, or choose Don't track this. A matched account brings in up to two years of history on the next sync.`) : null,
    rows.length ? h("div", { class: "fn-bank-accts" }, ...rows.map((f) => acctRow(f, accounts)))
      : h("p", { class: "fn-bank-hint" }, "Plaid hasn't reported any accounts here yet. They usually show up within a minute; Sync now checks again."));
}

function acctRow(f: FeedAccount, accounts: Account[]): HTMLElement {
  const loose = !f.account_id && !f.ignored;
  return h("div", { class: `fn-bank-acct${f.ignored ? " fn-off" : ""}` },
    h("div", { class: "fn-desc" }, h("strong", {}, f.name),
      loose ? h("span", { class: "fn-pill fn-pill-maybe fn-pill-sm" }, "Not matched") : null,
      f.error ? h("span", { class: "fn-pill fn-pill-maybe fn-pill-sm", title: f.error }, "Needs sign-in") : null),
    h("span", { class: "fn-num fn-bank-bal" }, f.balance == null ? "—" : usd2(f.balance),
      f.balance_date ? h("small", { class: "fn-muted" }, day(f.balance_date)) : null),
    matchSelect(f.feed_id, f.account_id, !!f.ignored, accounts));
}

/** Pick what's being added (it decides which banks Plaid lists), then open Plaid. */
function addBank(left: number): HTMLElement {
  let kind: BankKind = "bank";
  const choices = h("div", { class: "fn-kinds", role: "radiogroup", "aria-label": "What are you adding?" },
    ...KINDS.map((k, i) => {
      const input = h("input", { type: "radio", name: "fn-kind", value: k.value, ...(i === 0 ? { checked: "" } : {}) });
      input.addEventListener("change", () => { kind = k.value; });
      return h("label", { class: `fn-kind fn-tone-${k.tone}` }, input,
        h("span", { class: "fn-chip", "aria-hidden": "true" }, icon(k.icon, 18)),
        h("strong", {}, k.label), h("small", {}, `${k.examples}. Brings in ${k.brings.toLowerCase()}.`));
    }));
  return h("section", { class: "fn-card" },
    h("h2", {}, icon("plus", 16), " Add a bank"),
    h("p", { class: "fn-muted fn-note" }, `Plaid opens a window where you find your bank and sign in; this app never sees the password. Use a computer, since some banks sign in through a pop-up. ${left} connection${left === 1 ? "" : "s"} left.`),
    choices,
    button({ label: "Add a bank", variant: "primary", onClick: () => openLink(kind) }));
}

function turnOff(): HTMLElement {
  const off = button({ label: "Disconnect", variant: "danger", onClick: () => {
    if (!confirm("Turn off the bank feed? Every bank is unlinked at Plaid and the keys are forgotten. Nothing already logged is removed, and the connections you've used don't come back.")) return;
    send("DELETE", "/api/feed").catch((e) => alert(e.message));
  } });
  return h("section", { class: "fn-card fn-turnoff" },
    h("div", {}, h("h2", {}, "Turn off the bank feed"),
      h("p", { class: "fn-muted" }, "Unlinks every bank at Plaid and forgets the keys. Balances and transactions already logged stay.")),
    off);
}

function setup(): HTMLElement {
  return h("section", { class: "fn-card" },
    h("h2", {}, icon("bolt", 16), " Set up the bank feed"),
    h("p", { class: "fn-muted fn-note" }, "Plaid brings in every balance and transaction once a day, so you don't download statements. It's read-only: this app never sees your bank passwords, and you can unlink a bank any time."),
    h("ol", { class: "fn-steps" },
      h("li", {}, "Sign up at the ", h("a", { href: DASHBOARD, target: "_blank", rel: "noopener" }, "Plaid Dashboard"), ". New accounts get the free plan, which covers ten banks."),
      h("li", {}, "On the Keys page, request Production access and wait for Plaid to approve it."),
      h("li", {}, "Copy your client ID and the Production secret, and paste them here.")),
    keysForm());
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
type LinkError = { error_code: string; error_message: string; display_message: string | null } | null;
declare global {
  interface Window { Plaid?: { create(o: { token: string; onSuccess(publicToken: string, meta: LinkMeta): void; onExit(err: LinkError, meta: LinkMeta): void }): LinkHandler } }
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
      onExit: (err, meta) => {
        link.destroy();
        if (!err) return;
        const message = err.display_message || err.error_message;
        send("POST", "/api/feed/link-error", { institution: meta.institution?.name, error_code: err.error_code, message }).catch(() => {});
        alert(`Plaid couldn't link ${meta.institution?.name ?? "the bank"}: ${message}`);
      },
    });
    link.open();
  } catch (e) { alert((e as Error).message); }
}

/** What a feed account is: one of ours, or not tracked. */
function matchSelect(feedId: string, current: string | null, ignored: boolean, accounts: Account[]): HTMLElement {
  const sel = h("select", { class: "fn-input", "aria-label": "Which of your accounts is this?" },
    h("option", { value: "" }, "Pick an account…"), h("option", { value: "__ignore" }, "Don't track this"),
    ...accounts.filter((a) => !a.closed).map((a) => h("option", { value: a.id }, `${a.name}${a.last4 ? ` ••${a.last4}` : ""}`)));
  sel.value = ignored ? "__ignore" : current ?? "";
  sel.addEventListener("change", () => send("PATCH", `/api/feed/accounts/${encodeURIComponent(feedId)}`,
    sel.value === "__ignore" ? { ignored: true, account_id: null } : { account_id: sel.value || null, ignored: false }).catch((e) => alert(e.message)));
  return sel;
}
