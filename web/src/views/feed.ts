// The bank feed card on the Accounts page: connect SimpleFIN with a setup token,
// match each feed account to one of ours, sync now, disconnect.
import { button, table } from "@brainbot/web-toolkit/components";
import { muted, section } from "@brainbot/web-toolkit/soft";
import { send, type Account, type Feed } from "../api";
import { day, h, usd2 } from "../fmt";
import { icon } from "../icons";

const BRIDGE = "https://beta-bridge.simplefin.org/";

export function feedCard(feed: Feed, accounts: Account[]): HTMLElement {
  const title = h("span", {}, icon("bolt", 16), " Bank feed");
  if (!feed.connected) return section(title,
    h("p", { class: "fn-muted fn-note" }, "Pulls every balance and transaction once a day through SimpleFIN Bridge ($15 a year), so you don't download statements. " +
      "It's read-only: this app never sees your bank passwords, and you can cut it off any time."),
    h("ol", { class: "fn-steps" },
      h("li", {}, "Sign up at ", h("a", { href: BRIDGE, target: "_blank", rel: "noopener" }, "SimpleFIN Bridge"), " and connect your banks there."),
      h("li", {}, "In Bridge, create a setup token for a new app (call it finance)."),
      h("li", {}, "Paste it here. The first sync pulls all the history your banks allow.")),
    connectForm());

  const loose = feed.accounts.filter((f) => !f.account_id && !f.ignored).length;
  const sync = button({ label: "Sync now", onClick: async () => {
    sync.disabled = true;
    try { await send("POST", "/api/feed/sync"); } catch (e) { alert((e as Error).message); sync.disabled = false; }
  } });
  const off = button({ label: "Disconnect", variant: "danger", onClick: () => {
    if (!confirm("Disconnect the bank feed? Nothing already logged is removed. Also disable the finance app in SimpleFIN Bridge to cut it off there.")) return;
    send("DELETE", "/api/feed").catch((e) => alert(e.message));
  } });
  return section(title,
    h("p", { class: "fn-muted fn-note" },
      `Connected ${day(feed.connected_at)} · last synced ${feed.last_sync_at ? day(feed.last_sync_at) : "never"} · syncs once a day.`,
      loose ? ` ${loose} account${loose === 1 ? " isn't" : "s aren't"} matched yet: pick what each one is below, then Sync now to pull their history.` : ""),
    feed.last_error ? h("p", { class: "fn-warn" }, feed.last_error) : null,
    feed.accounts.length ? table({
      columns: ["At the bank", "Balance", "Is this account", ""],
      rows: feed.accounts.map((f) => [
        h("div", { class: "fn-desc" }, h("strong", {}, f.name), f.org ? h("small", { class: "fn-muted" }, f.org) : null),
        h("span", { class: "fn-num" }, `${usd2(f.balance)}${f.balance_date ? ` · ${day(f.balance_date)}` : ""}`),
        matchSelect(f.feed_id, f.account_id, !!f.ignored, accounts),
        f.error ? h("span", { class: "fn-pill fn-pill-maybe fn-pill-sm", title: f.error }, "Needs sign-in") : "",
      ]),
    }) : muted("SimpleFIN hasn't reported any accounts yet. Connect banks in SimpleFIN Bridge, then sync."),
    h("div", { class: "fn-row" }, sync, off));
}

function connectForm(): HTMLElement {
  const token = h("input", { class: "fn-input", placeholder: "Paste the setup token", "aria-label": "SimpleFIN setup token", autocomplete: "off" });
  const go = button({ label: "Connect", variant: "primary", onClick: async () => {
    if (!token.value.trim()) return token.focus();
    go.disabled = true;
    go.textContent = "Connecting… (the first sync can take a minute)";
    try { await send("POST", "/api/feed/connect", { token: token.value }); } catch (e) { alert((e as Error).message); go.disabled = false; go.textContent = "Connect"; }
  } });
  return h("div", { class: "fn-copyrow" }, token, go);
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
