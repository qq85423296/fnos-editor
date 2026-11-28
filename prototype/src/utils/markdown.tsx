import React from 'react';

function inline(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g).filter(Boolean);
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`') && part.endsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    const link = part.match(/^\[([^\]]+)\]\((https:\/\/[^)]+)\)$/);
    if (link) return <a key={index} href={link[2]} target="_blank" rel="noreferrer">{link[1]}</a>;
    return <React.Fragment key={index}>{part}</React.Fragment>;
  });
}

export function MarkdownPreview({ content }: { content: string }) {
  const lines = content.split('\n');
  const blocks: React.ReactNode[] = [];
  let inCode = false;
  let code: string[] = [];
  let list: string[] = [];
  let table: string[][] = [];

  const flushList = (key: number) => {
    if (!list.length) return;
    blocks.push(<ul key={`list-${key}`}>{list.map((item, index) => {
      const checkbox = item.match(/^\[([ xX])]\s+(.*)$/);
      if (checkbox) return <li key={index} className="task-item"><input type="checkbox" checked={checkbox[1].toLowerCase() === 'x'} disabled readOnly />{inline(checkbox[2])}</li>;
      return <li key={index}>{inline(item)}</li>;
    })}</ul>);
    list = [];
  };
  const flushTable = (key: number) => {
    if (table.length < 2) return;
    const [head, , ...rows] = table;
    blocks.push(<div className="preview-table-wrap" key={`table-${key}`}><table><thead><tr>{head.map((cell, i) => <th key={i}>{inline(cell)}</th>)}</tr></thead><tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{inline(cell)}</td>)}</tr>)}</tbody></table></div>);
    table = [];
  };

  lines.forEach((line, index) => {
    if (line.trim().startsWith('```')) {
      flushList(index);
      flushTable(index);
      if (inCode) {
        blocks.push(<pre key={`code-${index}`}><code>{code.join('\n')}</code></pre>);
        code = [];
      }
      inCode = !inCode;
      return;
    }
    if (inCode) {
      code.push(line);
      return;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushList(index);
      table.push(line.trim().slice(1, -1).split('|').map((cell) => cell.trim()));
      return;
    }
    flushTable(index);
    const listItem = line.match(/^\s*-\s+(.*)$/);
    if (listItem) {
      list.push(listItem[1]);
      return;
    }
    flushList(index);
    if (!line.trim()) return;
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = Math.min(heading[1].length + 1, 6);
      blocks.push(React.createElement(`h${level}`, { key: index }, inline(heading[2])));
      return;
    }
    if (/^\s*>/.test(line)) {
      blocks.push(<blockquote key={index}>{inline(line.replace(/^\s*>\s?/, ''))}</blockquote>);
      return;
    }
    blocks.push(<p key={index}>{inline(line)}</p>);
  });
  flushList(lines.length);
  flushTable(lines.length);
  if (inCode && code.length) blocks.push(<pre key="code-end"><code>{code.join('\n')}</code></pre>);
  return <article className="markdown-preview">{blocks}</article>;
}
