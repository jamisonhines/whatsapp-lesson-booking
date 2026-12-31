// When two addresses are one person's. No imports: the page uses it too.

/** An address without what makes no difference: letter case, and for Gmail the dots and a +tag. */
function plain(address: string): string {
  const a = address.trim().toLowerCase();
  const gmail = /^([^@]+)@(?:gmail|googlemail)\.com$/.exec(a);
  return gmail ? `${gmail[1]!.replace(/\+.*$/, "").replaceAll(".", "")}@gmail.com` : a;
}
export const same = (a: string | null, b: string | null) => a !== null && b !== null && plain(a) === plain(b);
