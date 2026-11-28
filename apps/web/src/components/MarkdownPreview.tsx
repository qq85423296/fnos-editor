import { useMemo } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { useWorkspace } from '../stores/workspace';

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer nofollow');
  }
});

export function MarkdownPreview({ content }: { content: string }) {
  const { setError } = useWorkspace();
  const html = useMemo(() => {
    const rendered = marked.parse(content, { gfm: true }) as string;
    const clean = DOMPurify.sanitize(rendered, {
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'style', 'form'],
    });
    // Images are deliberately rendered as placeholders until an authorized
    // resource endpoint exists. A preview must not fetch arbitrary NAS or
    // external URLs as a side effect of opening Markdown.
    const document = new DOMParser().parseFromString(clean, 'text/html');
    document.querySelectorAll('img').forEach((image) => {
      const placeholder = document.createElement('span');
      placeholder.className = 'markdown-image-placeholder';
      placeholder.textContent = `[图片：${image.getAttribute('alt') || '未加载'}]`;
      image.replaceWith(placeholder);
    });
    return document.body.innerHTML;
  }, [content]);

  return <article
    className="markdown-preview"
    dangerouslySetInnerHTML={{ __html: html }}
    onClick={(event) => {
      const anchor = (event.target as HTMLElement).closest('a');
      if (!anchor) return;
      event.preventDefault();
      const href = anchor.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href) || href.startsWith('mailto:')) {
        window.open(href, '_blank', 'noopener,noreferrer');
      } else {
        setError('预览中的相对链接暂不支持直接打开');
      }
    }}
  />;
}
