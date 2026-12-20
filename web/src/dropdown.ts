// One dropdown for the spending pages: a button that opens a list, with an optional search box, single or
// multi-select, and (for categories) "Create …" for a name that doesn't exist yet. Lives on <body> so a table
// can't clip it. On a phone it's a sheet from the bottom instead, so the keyboard and zoom don't fight it.
import { h } from "./fmt";

export type Item = { value: string; label: string; color?: string };

type Menu = {
  /** What's being picked ("Category for Uber, Dec 3"); the phone sheet shows it on top. */
  title: string;
  items: Item[];
  selected: string[];
  multi?: boolean;
  search?: boolean;
  /** Offer "Create “…”" for a search with no exact match (single-select only). */
  create?: boolean;
  /** Called with the new selection: on each pick for single-select, on each toggle for multi-select. */
  change: (values: string[]) => void;
};

let close: (() => void) | null = null; // the menu that's open, if any

export function openMenu(anchor: HTMLElement, m: Menu) {
  close?.();
  const sel = new Set(m.selected), sheet = matchMedia("(max-width: 760px)").matches;
  const search = m.search ? h("input", { class: "fn-input", type: "search", placeholder: m.create ? "Search or create" : "Search", "aria-label": "Search", autocomplete: "off" }) as HTMLInputElement : null;
  const list = h("ul", { class: "fn-pop-list", role: "listbox", ...(m.multi ? { "aria-multiselectable": "true" } : {}) });
  const pop = h("div", { class: `fn-pop${sheet ? " fn-pop-sheet" : ""}`, role: "dialog", "aria-label": m.title },
    sheet ? h("div", { class: "fn-pop-head" }, m.title) : null, search, list);
  const backdrop = sheet ? h("div", { class: "fn-pop-backdrop", "aria-hidden": "true" }) : null;
  // The sheet rides above the phone keyboard: keep its bottom on the visible part of the screen.
  const vv = window.visualViewport;
  const fit = () => { if (vv) { pop.style.bottom = `${Math.max(0, innerHeight - vv.height - vv.offsetTop)}px`; pop.style.maxHeight = `${vv.height * 0.85}px`; } };
  let rows: { item: Item; el: HTMLElement }[] = [], active = 0;

  const shut = () => {
    pop.remove(); backdrop?.remove(); document.removeEventListener("pointerdown", outside, true); window.removeEventListener("resize", shut);
    vv?.removeEventListener("resize", fit); vv?.removeEventListener("scroll", fit);
    anchor.setAttribute("aria-expanded", "false"); close = null;
  };
  const outside = (e: Event) => { if (!pop.contains(e.target as Node) && !anchor.contains(e.target as Node)) shut(); };
  const pick = (it: Item) => {
    if (!m.multi) { shut(); m.change([it.value]); return; }
    if (sel.has(it.value)) sel.delete(it.value); else sel.add(it.value);
    m.change([...sel]);
    fill(false);
  };
  const highlight = (i: number) => {
    active = Math.max(0, Math.min(i, rows.length - 1));
    rows.forEach((r, j) => r.el.classList.toggle("fn-pop-on", j === active));
    rows[active]?.el.scrollIntoView({ block: "nearest" });
  };
  const fill = (reset = true) => {
    const q = search?.value.trim() ?? "", ql = q.toLowerCase();
    const shown = m.items.filter((it) => it.label.toLowerCase().includes(ql));
    if (m.create && q && !m.items.some((it) => it.label.toLowerCase() === ql)) shown.push({ value: q, label: `Create “${q}”` });
    rows = shown.map((item) => {
      const on = sel.has(item.value);
      const el = h("li", { role: "option", "aria-selected": String(on), class: `fn-pop-item${on ? " fn-pop-cur" : ""}${item.label.startsWith("Create “") && item.value === q ? " fn-pop-new" : ""}` },
        m.multi ? h("span", { class: "fn-pop-check", "aria-hidden": "true" }) : null,
        item.color ? h("span", { class: "fn-dot", style: `--c:${item.color}`, "aria-hidden": "true" }) : null,
        h("span", {}, item.label));
      el.addEventListener("pointerdown", (e) => e.preventDefault()); // keep focus where it is
      el.addEventListener("click", () => pick(item));
      return { item, el };
    });
    list.replaceChildren(...rows.map((r) => r.el));
    if (reset) highlight(Math.max(0, q ? 0 : rows.findIndex((r) => sel.has(r.item.value))));
    else highlight(active);
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); highlight(active + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); highlight(active - 1); }
    else if (e.key === "Enter" || (e.key === " " && !search)) { e.preventDefault(); if (rows[active]) pick(rows[active].item); }
    else if (e.key === "Escape" || e.key === "Tab") { shut(); anchor.focus(); }
  };
  (search ?? pop).addEventListener("keydown", keys as EventListener);
  search?.addEventListener("input", () => fill());
  pop.tabIndex = -1;

  if (sheet) {
    // Opening the keyboard resizes the window, so the sheet only closes from the backdrop, a pick or Escape.
    backdrop!.addEventListener("click", shut);
    document.body.append(backdrop!, pop);
    fit(); vv?.addEventListener("resize", fit); vv?.addEventListener("scroll", fit);
  } else {
    const r = anchor.getBoundingClientRect(), w = Math.min(Math.max(240, r.width), window.innerWidth - 16);
    pop.style.width = `${w}px`;
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + window.scrollX}px`;
    pop.style.top = `${r.bottom + 6 + window.scrollY}px`;
    document.body.append(pop);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", shut);
  }
  fill();
  anchor.setAttribute("aria-expanded", "true");
  close = shut;
  // On a phone the keyboard waits until the search box is tapped.
  (sheet ? pop : search ?? pop).focus({ preventScroll: true });
}

/** A filter: looks like an input, shows what's picked ("All accounts", "Dining", "3 categories"). */
export function filterSelect(o: { items: Item[]; selected: string[]; multi?: boolean; search?: boolean; all: string; noun: string; aria: string; change: (v: string[]) => void }): HTMLButtonElement {
  let sel = o.selected;
  const text = h("span", { class: "fn-dd-text" });
  const b = h("button", { type: "button", class: "fn-dd", "aria-haspopup": "listbox", "aria-expanded": "false" }, text, h("span", { class: "fn-tag-caret", "aria-hidden": "true" })) as HTMLButtonElement;
  const show = () => {
    const names = sel.map((v) => o.items.find((it) => it.value === v)?.label ?? v);
    text.textContent = !names.length ? o.all : names.length <= 2 ? names.join(", ") : `${names.length} ${o.noun}`;
    b.setAttribute("aria-label", `${o.aria}: ${text.textContent}`);
  };
  show();
  b.addEventListener("click", () => openMenu(b, { title: o.aria, items: o.items, selected: sel, multi: o.multi, search: o.search,
    change: (v) => { sel = o.multi ? v : v.filter((x) => x !== ""); show(); o.change(sel); } }));
  return b;
}

/** A transaction's category as a colored tag; click it to search, pick, or create a category. */
export function categoryTag(o: { current: string | null; categories: string[]; color: (c: string) => string; label?: string; aria: string; pick: (c: string | null) => Promise<unknown> }): HTMLButtonElement {
  const text = o.label ?? o.current ?? "Uncategorized";
  const b = h("button", { type: "button", class: `fn-tag${!o.label && !o.current ? " fn-tag-none" : ""}`, "aria-haspopup": "listbox", "aria-expanded": "false",
    "aria-label": `${o.aria}: ${text}`, ...(o.current && !o.label ? { style: `--c:${o.color(o.current)}` } : {}) },
    h("span", {}, text), h("span", { class: "fn-tag-caret", "aria-hidden": "true" })) as HTMLButtonElement;
  // Show the pick right away; the saved list redraws a moment later. A failed save puts the old one back.
  const paint = (c: string | null) => {
    if (o.label) return;
    (b.firstChild as HTMLElement).textContent = c ?? "Uncategorized";
    b.classList.toggle("fn-tag-none", !c);
    if (c) b.style.setProperty("--c", o.color(c)); else b.style.removeProperty("--c");
    b.setAttribute("aria-label", `${o.aria}: ${c ?? "Uncategorized"}`);
  };
  b.addEventListener("click", () => openMenu(b, { title: o.aria,
    items: [{ value: "", label: "Uncategorized (automatic)" }, ...o.categories.map((c) => ({ value: c, label: c, color: o.color(c) }))],
    selected: o.label ? [] : [o.current ?? ""], search: true, create: true,
    change: async ([v]) => {
      paint(v || null);
      b.disabled = true;
      await o.pick(v || null).catch((e) => { paint(o.current); alert(e.message); });
      b.disabled = false;
    },
  }));
  return b;
}
