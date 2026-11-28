import type { Language } from '../types';

const escapeHtml = (value: string) => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#039;');

function highlightYamlLine(line: string) {
  const commentAt = line.indexOf('#');
  const source = commentAt >= 0 ? line.slice(0, commentAt) : line;
  const comment = commentAt >= 0 ? line.slice(commentAt) : '';
  let html = escapeHtml(source)
    .replace(/^(\s*(?:-\s+)?)([\w.-]+)(:)/, '$1<span class="token-key">$2</span><span class="token-punctuation">$3</span>')
    .replace(/(&quot;.*?&quot;|&#039;.*?&#039;)/g, '<span class="token-string">$1</span>')
    .replace(/\b(true|false|null|yes|no)\b/gi, '<span class="token-keyword">$1</span>')
    .replace(/\b(\d+(?:\.\d+)*)\b/g, '<span class="token-number">$1</span>');
  if (comment) html += `<span class="token-comment">${escapeHtml(comment)}</span>`;
  return html;
}

function highlightNginxLine(line: string) {
  const commentAt = line.indexOf('#');
  const source = commentAt >= 0 ? line.slice(0, commentAt) : line;
  const comment = commentAt >= 0 ? line.slice(commentAt) : '';
  let html = escapeHtml(source)
    .replace(/(\$[\w_]+)/g, '<span class="token-variable">$1</span>')
    .replace(/(&quot;.*?&quot;)/g, '<span class="token-string">$1</span>')
    .replace(/^(\s*)(server|location|listen|server_name|proxy_pass|proxy_http_version|proxy_set_header|return)\b/, '$1<span class="token-keyword">$2</span>');
  if (comment) html += `<span class="token-comment">${escapeHtml(comment)}</span>`;
  return html;
}

function highlightMarkdownLine(line: string) {
  if (/^#{1,6}\s/.test(line)) return `<span class="token-keyword">${escapeHtml(line)}</span>`;
  if (/^\s*>/.test(line)) return `<span class="token-comment">${escapeHtml(line)}</span>`;
  return escapeHtml(line)
    .replace(/(\*\*[^*]+\*\*)/g, '<span class="token-key">$1</span>')
    .replace(/(`[^`]+`)/g, '<span class="token-string">$1</span>');
}

function highlightJsonLine(line: string) {
  return escapeHtml(line)
    .replace(/(&quot;[\w.-]+&quot;)(\s*:)/g, '<span class="token-key">$1</span><span class="token-punctuation">$2</span>')
    .replace(/:\s*(&quot;.*?&quot;)/g, ': <span class="token-string">$1</span>')
    .replace(/\b(true|false|null)\b/g, '<span class="token-keyword">$1</span>')
    .replace(/\b(\d+(?:\.\d+)*)\b/g, '<span class="token-number">$1</span>');
}

export function highlight(content: string, language: Language) {
  const transform = language === 'yaml'
    ? highlightYamlLine
    : language === 'nginx'
      ? highlightNginxLine
      : language === 'markdown'
        ? highlightMarkdownLine
        : language === 'json'
          ? highlightJsonLine
          : (line: string) => escapeHtml(line);
  return content.split('\n').map(transform).join('\n');
}
