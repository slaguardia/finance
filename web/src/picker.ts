// A category picker that looks like a tag: click it, type to filter, pick one (or create a new category).
import { h } from "./fmt";

type Opts = {
  /** The category now, or null for uncategorized. */
  current: string | null;
  categories: string[];
  /** What the tag says before anything is picked (the bulk bar's "Sort as…"). Defaults to the current category. */
  label?: string;
  /** Names the tag for screen readers, e.g. "Category for Uber, Nov 26". */
  aria: string;
  /** null = back to automatic sorting. */
  pick: (category: string | null) => Promise<unknown>;
};

let open: (() => void) | null = null; // closes the picker that's open, if any

export function categoryPicker(o: Opts): HTMLButtonElement {
  const text = o.label ?? o.current ?? "Uncategorized";
  const tag = h("button", { type: "button", class: `fn-tag${!o.label && !o.current ? " fn-tag-none" : ""}`, "aria-haspopup": "listbox", "aria-expanded": "false", "aria-label": `${o.aria}: ${text}` },
    h("span", {}, text), h("span", { class: "fn-tag-caret", "aria-hidden": "true" })) as HTMLButtonElement;
  tag.addEventListener("click", (e) => { e.stopPropagation(); show(tag, o); });
  return tag;
}

function show(tag: HTMLButtonElement, o: Opts) {
  open?.();
  const search = h("input", { class: "fn-input", type: "search", placeholder: "Search or create", "aria-label": "Search categories", autocomplete: "off" }) as HTMLInputElement;
  const list = h("ul", { class: "fn-pop-list", role: "listbox", "aria-label": "Categories" });
  const pop = h("div", { class: "fn-pop" }, search, list);
  let items: { value: string | null; label: string; el: HTMLElement }[] = [], active = 0;

  const close = () => { pop.remove(); document.removeEventListener("pointerdown", outside, true); window.removeEventListener("resize", close); tag.setAttribute("aria-expanded", "false"); open = null; };
  const outside = (e: Event) => { if (!pop.contains(e.target as Node) && e.target !== tag) close(); };
  const choose = async (v: string | null) => {
    close();
    tag.disabled = true;
    await o.pick(v).catch((e) => alert(e.message));
    tag.disabled = false;
  };
  const highlight = (i: number) => {
    active = Math.max(0, Math.min(i, items.length - 1));
    items.forEach((it, j) => it.el.classList.toggle("fn-pop-on", j === active));
    items[active]?.el.scrollIntoView({ block: "nearest" });
  };
  const fill = () => {
    const q = search.value.trim(), ql = q.toLowerCase();
    const matches = o.categories.filter((c) => c.toLowerCase().includes(ql));
    const opts: { value: string | null; label: string }[] = [
      ...(q ? [] : [{ value: null, label: "Uncategorized (automatic)" }]),
      ...matches.map((c) => ({ value: c, label: c })),
      ...(q && !o.categories.some((c) => c.toLowerCase() === ql) ? [{ value: q, label: `Create “${q}”` }] : []),
    ];
    items = opts.map((it) => {
      const el = h("li", { role: "option", class: `fn-pop-item${it.value === o.current ? " fn-pop-cur" : ""}${it.label.startsWith("Create") && it.value === q ? " fn-pop-new" : ""}` }, it.label);
      el.addEventListener("pointerdown", (e) => e.preventDefault()); // keep focus in the search box
      el.addEventListener("click", () => choose(it.value));
      return { ...it, el };
    });
    list.replaceChildren(...items.map((it) => it.el));
    highlight(Math.max(0, items.findIndex((it) => it.value === o.current && !q)));
  };
  search.addEventListener("input", fill);
  search.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); highlight(active + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); highlight(active - 1); }
    else if (e.key === "Enter") { e.preventDefault(); if (items[active]) choose(items[active].value); }
    else if (e.key === "Escape") { close(); tag.focus(); }
  });

  // Under the tag, kept on screen; it lives on <body> so table overflow can't clip it.
  const r = tag.getBoundingClientRect(), w = Math.min(260, window.innerWidth - 16);
  pop.style.width = `${w}px`;
  pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + window.scrollX}px`;
  pop.style.top = `${r.bottom + 6 + window.scrollY}px`;
  document.body.append(pop);
  fill();
  tag.setAttribute("aria-expanded", "true");
  document.addEventListener("pointerdown", outside, true);
  window.addEventListener("resize", close);
  open = close;
  search.focus();
}
