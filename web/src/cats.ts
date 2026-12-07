// One color per spending category, for the tags and the filter list. Categories you make yourself get one from the
// spare colors, picked from the name so it stays the same.
const FIXED: Record<string, string> = {
  Groceries: "var(--yes)", Dining: "var(--link)", Shopping: "var(--accent)", Gas: "var(--maybe)", Travel: "var(--cat-fitness)",
  Coffee: "var(--cat-fees)", Car: "var(--cat-debt)", Transport: "var(--cat-insurance)", Subscriptions: "var(--cat-subscription)",
  Utilities: "var(--cat-utilities)", Health: "var(--cat-membership)", Fitness: "var(--cat-teal)", Entertainment: "var(--cat-business)",
  Housing: "var(--cat-rent)", Bills: "var(--cat-sky)", Fees: "var(--cat-gold)", Gifts: "var(--cat-rose)", Other: "var(--cat-other)",
  Transfer: "var(--fg-muted)", Income: "var(--yes)",
};
const SPARE = ["var(--cat-rose)", "var(--cat-teal)", "var(--cat-gold)", "var(--cat-sky)", "var(--cat-business)", "var(--cat-rent)", "var(--cat-subscription)", "var(--cat-membership)"];

export function catColor(c: string): string {
  if (FIXED[c]) return FIXED[c];
  let n = 0;
  for (const ch of c) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return SPARE[n % SPARE.length];
}
