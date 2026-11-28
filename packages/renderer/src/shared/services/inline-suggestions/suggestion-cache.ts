interface CacheEntry {
  uri: string;
  before: string;
  after: string;
  text: string;
}

/**
 * Recent suggestions per document. Answers without a request when the cursor
 * returns to a spot already asked about, or when the user types the start of
 * the shown suggestion (the rest is still valid).
 */
export class SuggestionCache {
  private entries: CacheEntry[] = [];

  constructor(private readonly capacity: number = 30) {}

  get(uri: string, before: string, after: string): string | null {
    for (const entry of this.entries) {
      if (entry.uri !== uri || entry.after !== after) {
        continue;
      }
      if (entry.before === before) {
        return entry.text;
      }
      if (before.startsWith(entry.before)) {
        const typed = before.slice(entry.before.length);
        if (typed.length < entry.text.length && entry.text.startsWith(typed)) {
          return entry.text.slice(typed.length);
        }
      }
    }
    return null;
  }

  set(uri: string, before: string, after: string, text: string): void {
    this.entries = [
      { uri, before, after, text },
      ...this.entries.filter(
        (entry) =>
          !(
            entry.uri === uri &&
            entry.before === before &&
            entry.after === after
          )
      ),
    ].slice(0, this.capacity);
  }

  clear(): void {
    this.entries = [];
  }
}
