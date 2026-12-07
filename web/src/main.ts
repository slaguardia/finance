import "@brainbot/web-toolkit/base.css";
import "@brainbot/web-toolkit/components.css";
import "@brainbot/web-toolkit/soft.css";
import "./style.css";
import type { View } from "@brainbot/web-toolkit/shell";
import { softApp } from "@brainbot/web-toolkit/soft";
import { registerSW } from "@brainbot/web-toolkit/pwa";
import { OverviewView } from "./views/overview";
import { AccountsView, AccountView, BanksView, ManualView } from "./views/accounts";
import { BudgetView } from "./views/budget";
import { DebtView } from "./views/debt";
import { DocumentsView } from "./views/documents";
import { SpendingView } from "./views/spending";
import { LogView } from "./views/log";
import { BacklogView } from "./views/backlog";
import { startLive } from "./live";
import { icon } from "./icons";

const routes: Record<string, () => View> = {
  "": OverviewView,
  "accounts": AccountsView,
  "accounts/banks": BanksView,
  "accounts/manual": ManualView,
  "account/": AccountView,
  "budget": BudgetView,
  "spending": SpendingView,
  "debt": DebtView,
  "documents": DocumentsView,
  "backlog": BacklogView,
  "log": LogView,
};

// The shared soft shell: icon sidebar that folds to a rail, Accounts' sub-pages in a
// collapsible group (tabs on the page on a phone), no blank flash between pages.
const { rerender } = softApp(routes, {
  title: "finance",
  nav: [
    { label: "Overview", href: "#", icon: icon("home", 18) },
    { label: "Accounts", href: "#accounts", icon: icon("wallet", 18), match: /^accounts?\//, children: [
      { label: "All accounts", href: "#accounts", match: /^(accounts$|account\/)/ },
      { label: "Linked banks", href: "#accounts/banks", match: /^accounts\/banks/ },
      { label: "Log by hand", href: "#accounts/manual", match: /^accounts\/manual/ },
    ] },
    { label: "Budget", href: "#budget", icon: icon("pie", 18) },
    { label: "Spending", href: "#spending", icon: icon("receipt", 18) },
    { label: "Debt", href: "#debt", icon: icon("down", 18) },
    { label: "Documents", href: "#documents", icon: icon("file", 18), short: "Docs" },
    { label: "Backlog", href: "#backlog", icon: icon("list", 18) },
    { label: "Log", href: "#log", icon: icon("clock", 18) },
  ],
});
registerSW();
startLive(rerender);
