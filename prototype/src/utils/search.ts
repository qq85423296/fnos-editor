export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  useRegex: boolean;
}

export interface TextMatch {
  start: number;
  end: number;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function findMatches(content: string, query: string, options: SearchOptions): { matches: TextMatch[]; error?: string } {
  if (!query) return { matches: [] };
  try {
    const source = options.useRegex ? query : escapeRegExp(query);
    const wrapped = options.wholeWord ? `\\b(?:${source})\\b` : source;
    const flags = options.caseSensitive ? 'g' : 'gi';
    const regex = new RegExp(wrapped, flags);
    const matches: TextMatch[] = [];
    let result: RegExpExecArray | null;
    while ((result = regex.exec(content)) !== null) {
      if (result[0].length === 0) {
        regex.lastIndex += 1;
        continue;
      }
      matches.push({ start: result.index, end: result.index + result[0].length });
      if (matches.length >= 10000) break;
    }
    return { matches };
  } catch {
    return { matches: [], error: '正则表达式无效，请检查括号、转义和量词。' };
  }
}

export function replaceMatches(content: string, matches: TextMatch[], replacement: string, index?: number) {
  const selected = index === undefined ? matches : matches.filter((_, matchIndex) => matchIndex === index);
  if (!selected.length) return { content, count: 0 };
  let next = content;
  for (const match of [...selected].sort((a, b) => b.start - a.start)) {
    next = `${next.slice(0, match.start)}${replacement}${next.slice(match.end)}`;
  }
  return { content: next, count: selected.length };
}
