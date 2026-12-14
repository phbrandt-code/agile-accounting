/** En token är antingen ett ord/sträng eller en objektlista inom { }. */
export type Token = { kind: "word"; value: string } | { kind: "list"; items: string[] };

/**
 * Delar upp en SIE-rad i tokens enligt SIE 4B:
 * - fält separeras med mellanslag eller tab
 * - strängar kan citeras med "..." och \" inuti
 * - objektlistor skrivs { dim "obj" dim "obj" }
 */
export function tokenizeLine(line: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = line.length;

  const readWord = (): string => {
    if (line[i] === '"') {
      i++;
      let s = "";
      while (i < n && line[i] !== '"') {
        if (line[i] === "\\" && i + 1 < n) {
          s += line[i + 1];
          i += 2;
        } else s += line[i++];
      }
      i++; // avslutande "
      return s;
    }
    let s = "";
    while (i < n && !/[\s{}]/.test(line[i]!)) s += line[i++];
    return s;
  };

  while (i < n) {
    const c = line[i]!;
    if (c === " " || c === "\t") {
      i++;
    } else if (c === "{") {
      i++;
      const items: string[] = [];
      while (i < n && line[i] !== "}") {
        if (line[i] === " " || line[i] === "\t") i++;
        else items.push(readWord());
      }
      i++; // }
      tokens.push({ kind: "list", items });
    } else if (c === "}") {
      tokens.push({ kind: "word", value: "}" });
      i++;
    } else {
      tokens.push({ kind: "word", value: readWord() });
    }
  }
  return tokens;
}
