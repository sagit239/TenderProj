import "server-only";
import { createHmac } from "node:crypto";

// Privacy layer of the AI assistant (ADR-39). Everything that goes to n8n and the external AI
// passes through scrub(): team member names and tender names become per-conversation aliases
// ("אחראי K7Q", "מכרז M4P"), and e-mails, phone numbers, links, ID and card numbers and the
// blocked terms become "[הוסר]". restore() turns the aliases in the answer back into real names,
// only inside the app. This is one layer among several: only allow-listed fields are sent at all,
// real data stays blocked until a provider is approved, and the input carries a privacy note.

export const REMOVED = "[הוסר]";
const MEMBER_PREFIX = "אחראי";
const TENDER_PREFIX = "מכרז";
// Unambiguous letters and digits for the alias codes
const ALPHABET = "ACDEFHJKLMNPQRTUVWXY3479";
// Hebrew one-letter prefixes (ו, ה, ב, כ, ל, מ, ש) may be glued to a name
const PREFIX = "[ובכלמשה]{0,2}";
const NOT_WORD = "[\\p{L}\\p{N}]";

type Named = { id: string; name: string; tender_number?: string | null };

// Everyday words of the domain. A single word is replaced by an alias in free text only when it
// is clearly a name: never one of these words, and never a word that also appears in a tender
// name. Otherwise ordinary text ("איזה מכרז", "תעודת בדיקה") turned into aliases and the agent
// got garbled questions and data (found in Production, ADR-49).
const COMMON_WORDS = new Set([
  "מכרז", "מכרזים", "המכרז", "המכרזים", "דמו", "בדיקה", "בדיקות", "ניסיון", "טסט", "test", "demo", "צוות",
  "מנהל", "מנהלת", "ראש", "אחראי", "אחראית", "רכש", "משרד", "מחלקה", "מחלקת", "הנהלה", "כספים", "משפטי",
  "משפטית", "יועץ", "יועצת", "עוזר", "עוזרת", "חדש", "חדשה", "כללי", "כללית", "אחר", "אחרת", "עבודה",
]);
const letters = (word: string) => normalizeName(word.replace(/[^\p{L}\p{N}]/gu, ""));
// One word without a digit: in free text it may be an ordinary word, so it counts as the tender's
// name only right after "מכרז" ("מכרז בדיקה", "במכרז בדיקה")
const isWeakName = (name: string) => !/\s/.test(name.trim()) && !/\d/.test(name);

const BIDI = /[‎‏‪-‮⁦-⁩]/g;

// Same cleaning as the n8n sub-workflows: no direction marks, single spaces, no leading "מכרז"
export function normalizeName(value: unknown): string {
  return String(value ?? "")
    .replace(BIDI, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^מכרז\s+/, "")
    .trim()
    .toLowerCase();
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function code(key: string, kind: string, id: string, length: number) {
  const bytes = createHmac("sha256", key).update(`${kind}:${id}`).digest();
  let out = "";
  for (let i = 0; i < length; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

// Aliases that are stable inside a conversation and different between conversations
function makeAliases(key: string, kind: string, prefix: string, items: Named[]) {
  const result = new Map<string, string>();
  const used = new Set<string>();
  for (const item of items) {
    let length = 3;
    let alias = `${prefix} ${code(key, kind, item.id, length)}`;
    while (used.has(alias) && length < 8) alias = `${prefix} ${code(key, kind, item.id, ++length)}`;
    used.add(alias);
    result.set(item.id, alias);
  }
  return result;
}

// Israeli ID check digit, so that ordinary 9-digit numbers are kept
function isIsraeliId(digits: string) {
  if (!/^\d{9}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let n = Number(digits[i]) * ((i % 2) + 1);
    if (n > 9) n -= 9;
    sum += n;
  }
  return sum % 10 === 0;
}

function passesLuhn(digits: string) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
// Israeli landline and mobile numbers, and international numbers that start with "+"
const PHONE = /(?<![\d+])(?:(?:\+|00)972[-\s]?|0)(?:[2-489]|[57]\d)[-\s]?\d{3}[-\s]?\d{4}(?!\d)|\+\d{1,3}(?:[-\s]?\d){7,13}(?!\d)/g;
const DIGIT_RUN = /(?<![\d,.])\d(?:[-\s]?\d){8,18}(?![\d,.])/g;

export class PrivacyMap {
  private readonly memberAlias: Map<string, string>;
  private readonly tenderAlias: Map<string, string>;
  private readonly namePattern: RegExp | null;
  private readonly nameToAlias = new Map<string, string>();
  private readonly aliasToName = new Map<string, string>();
  private readonly aliasPattern: RegExp | null;
  private readonly blocked: RegExp | null;

  constructor(key: string, members: Named[], tenders: Named[], blockedTerms: string[] = []) {
    this.memberAlias = makeAliases(key, "member", MEMBER_PREFIX, members);
    this.tenderAlias = makeAliases(key, "tender", TENDER_PREFIX, tenders);

    // Full names, plus each part of a member's name when no other member shares it
    const tokenCount = new Map<string, number>();
    for (const m of members) {
      for (const part of new Set(m.name.trim().split(/\s+/))) {
        tokenCount.set(part, (tokenCount.get(part) ?? 0) + 1);
      }
    }
    // Words that appear in tender names are words of the domain, not names of people
    const tenderWords = new Set(tenders.flatMap((t) => t.name.split(/\s+/).map(letters)).filter((w) => w.length >= 2));
    const everyday = (word: string) => COMMON_WORDS.has(letters(word)) || tenderWords.has(letters(word));
    const add = (name: string, alias: string) => {
      const clean = name.replace(BIDI, "").trim().replace(/\s+/g, " ");
      if (clean.length < 2) return;
      const k = clean.toLowerCase();
      if (!this.nameToAlias.has(k)) this.nameToAlias.set(k, alias);
    };
    for (const m of members) {
      const alias = this.memberAlias.get(m.id)!;
      this.aliasToName.set(alias, m.name.trim());
      if (!isWeakName(m.name) || !everyday(m.name)) add(m.name, alias);
    }
    for (const t of tenders) {
      const alias = this.tenderAlias.get(t.id)!;
      this.aliasToName.set(alias, t.name.trim());
      // The number from the tender's own field, as a token ("מספר M4P") that restore() turns back
      const number = t.tender_number?.trim();
      if (number) this.aliasToName.set(this.numberToken(alias), number);
      const full = t.name.replace(BIDI, "").trim();
      add(isWeakName(full) ? `${TENDER_PREFIX} ${full}` : full, alias);
      // Without its leading "מכרז", when what is left is still a clear name
      const bare = full.replace(/^מכרז\s+/, "");
      if (bare.length >= 4) add(isWeakName(bare) ? `${TENDER_PREFIX} ${bare}` : bare, alias);
    }
    for (const m of members) {
      const alias = this.memberAlias.get(m.id)!;
      for (const part of m.name.trim().split(/\s+/)) {
        // A part that is also an everyday word ("מכרז", "דמו") is not a name on its own: it
        // would turn that word into an alias in every question (found in Production, ADR-49)
        if (tokenCount.get(part) === 1 && !everyday(part)) add(part, alias);
      }
    }

    // Longest names first, so a full name wins over one of its parts
    const names = [...this.nameToAlias.keys()].sort((a, b) => b.length - a.length);
    this.namePattern = names.length
      ? new RegExp(
          `(?<!${NOT_WORD})(${PREFIX})(${names.map((n) => escapeRegex(n).replace(/ /g, "\\s+")).join("|")})(?!${NOT_WORD})`,
          "giu",
        )
      : null;

    const aliases = [...this.aliasToName.keys()].sort((a, b) => b.length - a.length);
    // The model sometimes misspells the word before the code ("מככרז 4U9"): the code decides
    this.aliasPattern = aliases.length
      ? new RegExp(`(?:${aliases.map(escapeRegex).join("|")}|(?:[מכ]{2,4}רז|אחר[אי]{0,2}|מספר)\\s+[A-Z0-9]{3,8}(?![A-Za-z0-9]))`, "g")
      : null;

    const terms = blockedTerms.filter((t) => t.trim().length >= 2).sort((a, b) => b.length - a.length);
    this.blocked = terms.length ? new RegExp(terms.map((t) => escapeRegex(t.trim())).join("|"), "giu") : null;
  }

  memberName(id: string): string | null {
    return this.memberAlias.get(id) ?? null;
  }

  tenderName(id: string): string | null {
    return this.tenderAlias.get(id) ?? null;
  }

  private numberToken(alias: string) {
    return `מספר ${alias.slice(TENDER_PREFIX.length + 1)}`;
  }

  // The tender number from its dedicated field, as a token; null when the field is empty, so a
  // number inside the name is never shown as the tender number
  tenderNumber(id: string): string | null {
    const alias = this.tenderAlias.get(id);
    return alias && this.aliasToName.has(this.numberToken(alias)) ? this.numberToken(alias) : null;
  }

  // The tenders whose alias appears in a text (the model's answer, before restore)
  tendersInText(text: string): Set<string> {
    const found = new Set<string>();
    for (const [id, alias] of this.tenderAlias) if (text.includes(alias)) found.add(id);
    return found;
  }

  // The tender whose alias appears in the text, e.g. "מכרז M4P" or just "M4P"
  tenderIdForAlias(text: string): string | null {
    const value = normalizeName(text);
    for (const [id, alias] of this.tenderAlias) {
      const codePart = normalizeName(alias);
      if (value === codePart || new RegExp(`(^|[^a-z0-9])${escapeRegex(codePart)}([^a-z0-9]|$)`).test(value)) {
        return id;
      }
    }
    return null;
  }

  scrub(text: unknown): string {
    let out = String(text ?? "").replace(BIDI, "");
    // Contact details and links first, so a name inside an e-mail address does not survive
    out = out.replace(EMAIL, REMOVED).replace(URL_PATTERN, REMOVED).replace(PHONE, REMOVED);
    out = out.replace(DIGIT_RUN, (run) => {
      const digits = run.replace(/[-\s]/g, "");
      if (isIsraeliId(digits)) return REMOVED;
      if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) return REMOVED;
      return run;
    });
    if (this.blocked) out = out.replace(this.blocked, REMOVED);
    if (this.namePattern) {
      out = out.replace(this.namePattern, (whole, prefix: string, name: string) => {
        const alias = this.nameToAlias.get(name.replace(/\s+/g, " ").toLowerCase());
        return alias ? `${prefix}${alias}` : whole;
      });
    }
    return out;
  }

  // Back to the real names, for display inside the app only
  restore(text: string): string {
    return this.aliasPattern ? text.replace(this.aliasPattern, (alias) => this.aliasToName.get(alias) ?? this.misspelled(alias) ?? alias) : text;
  }

  // "מככרז 4U9" → the tender whose code is 4U9; "אחרי K7Q" → the member whose code is K7Q
  private misspelled(text: string): string | null {
    const [word, code] = text.split(/\s+/);
    const prefix = word === "מספר" ? "מספר" : /רז$/.test(word) ? TENDER_PREFIX : MEMBER_PREFIX;
    return this.aliasToName.get(`${prefix} ${code}`) ?? null;
  }
}
