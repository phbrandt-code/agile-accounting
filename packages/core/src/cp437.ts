/**
 * SIE-filer med #FORMAT PC8 använder IBM-teckentabell 437 (CP437).
 * TextDecoder stöder inte CP437 överallt (t.ex. inte i Workers), så tabellen finns här.
 */
const HIGH =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";

const ENCODE = new Map<string, number>();
for (let i = 0; i < HIGH.length; i++) ENCODE.set(HIGH[i]!, 128 + i);

export function decodeCp437(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b < 128 ? String.fromCharCode(b) : HIGH[b - 128];
  return out;
}

export function encodeCp437(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  let n = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c < 128) out[n++] = c;
    else out[n++] = ENCODE.get(ch) ?? 0x3f; // '?' för tecken som saknas i CP437
  }
  return out.subarray(0, n);
}
