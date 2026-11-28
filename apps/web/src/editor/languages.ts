import { LanguageDescription, StreamLanguage } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { languages } from '@codemirror/language-data';

const languageAliases: Record<string, string> = {
  sh: 'Shell', bash: 'Shell', zsh: 'Shell', ksh: 'Shell',
  ps1: 'PowerShell', psm1: 'PowerShell', psd1: 'PowerShell',
  js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JSX',
  ts: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript', tsx: 'TSX',
  json: 'JSON', jsonc: 'JSON', json5: 'JSON', map: 'JSON', jsonld: 'JSON-LD',
  md: 'Markdown', markdown: 'Markdown', mkd: 'Markdown', mdx: 'Markdown',
  yaml: 'YAML', yml: 'YAML', xml: 'XML', xsl: 'XML', xsd: 'XML', svg: 'XML',
  html: 'HTML', htm: 'HTML', hbs: 'HTML', handlebars: 'HTML', vue: 'Vue', svelte: 'HTML',
  css: 'CSS', scss: 'SCSS', sass: 'Sass', less: 'LESS',
  py: 'Python', pyw: 'Python', pyi: 'Python', go: 'Go', rs: 'Rust',
  java: 'Java', kt: 'Kotlin', kts: 'Kotlin', groovy: 'Groovy', gradle: 'Groovy',
  c: 'C', h: 'C', ino: 'C', cpp: 'C++', 'c++': 'C++', cc: 'C++', cxx: 'C++',
  hpp: 'C++', 'h++': 'C++', hh: 'C++', hxx: 'C++', cs: 'C#',
  m: 'Objective-C', mm: 'Objective-C++', php: 'PHP', php3: 'PHP', php4: 'PHP',
  php5: 'PHP', php7: 'PHP', phtml: 'PHP', rb: 'Ruby', sql: 'SQL', lua: 'Lua',
  pl: 'Perl', pm: 'Perl', r: 'R', swift: 'Swift', dart: 'Dart',
  conf: 'Nginx', cnf: 'Nginx', nginx: 'Nginx', ini: 'Properties files',
  properties: 'Properties files', in: 'Properties files', toml: 'TOML',
  diff: 'diff', patch: 'diff', proto: 'ProtoBuf',
};

export const logLanguage = StreamLanguage.define({
  name: 'log',
  token(stream) {
    if (stream.match(/\s+/)) return null;
    if (stream.match(/\b(?:ERROR|FATAL|SEVERE)\b/i)) return 'atom';
    if (stream.match(/\b(?:WARN|WARNING)\b/i)) return 'keyword';
    if (stream.match(/\bINFO\b/i)) return 'propertyName';
    if (stream.match(/\b(?:DEBUG|TRACE)\b/i)) return 'comment';
    if (stream.match(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/)) return 'number';
    if (stream.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/)) return 'number';
    if (stream.match(/https?:\/\/[^\s]+/)) return 'link';
    if (stream.match(/"(?:\\.|[^"])*"|'(?:\\.|[^'])*'/)) return 'string';
    if (stream.match(/\b[A-Za-z_][\w.-]*(?==)/)) return 'propertyName';
    if (stream.match(/\b\d+(?:\.\d+)?\b/)) return 'number';
    if (stream.match(/\[[A-Za-z][^\]\s]*\]/)) return 'atom';
    stream.next();
    return null;
  },
});

export function isLogFilename(fileName: string): boolean {
  return /\.(?:log|out|err|trace)$/i.test(fileName);
}

export function languageDescriptionFor(fileName: string): LanguageDescription | null {
  const baseName = fileName.split('/').pop()?.toLowerCase() || '';
  if (baseName === 'dockerfile' || baseName === 'containerfile' || baseName.endsWith('.dockerfile')) {
    return languages.find((language) => language.name === 'Dockerfile') ?? null;
  }
  const extension = baseName.includes('.') ? baseName.split('.').pop() || '' : '';
  const languageName = languageAliases[extension];
  if (languageName) {
    const exact = languages.find((language) => language.name === languageName);
    if (exact) return exact;
  }
  return LanguageDescription.matchFilename(languages, baseName);
}

export async function loadLanguageExtension(fileName: string): Promise<Extension[]> {
  if (isLogFilename(fileName)) return [logLanguage];
  const description = languageDescriptionFor(fileName);
  if (!description) return [];
  return [await description.load()];
}
