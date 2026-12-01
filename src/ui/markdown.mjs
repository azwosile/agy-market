// Safe zero-dependency Markdown-to-HTML renderer for plugin README & changelog previews (`src/ui/markdown.mjs`).
// Supports common GitHub-Flavored Markdown AND allowlisted safe HTML elements (`<details>`, `<summary>`,
// `<div align>`, `<p align>`, `<center>`, `<table>`, `<a>`, `<br>`, `<hr>`, `<kbd>`, `<sub>`, `<sup>`,
// `<strong>`, `<em>`, `<code>`, `<h1-h6>`, `<ul>/<ol>/<li>`, `<blockquote>`, `<pre>`, `<img>` -> alt chip)
// while stripping dangerous tags (`<script>`, `<style>`, `<iframe>`, `<object>`, `<embed>`, `<svg>`) and
// all event handlers / unsafe URL protocols.
// Converts internal `sidecar://` URIs into Sidebar opener buttons so zero raw
// Chromium-blocked protocol `<a href>` links ever appear inside the isolated Sidebar iframe.

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STRIP_WITH_CONTENT_RE = /<(script|style|iframe|object|embed|svg|math|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const STRIP_SELF_OR_UNPAIRED_DANGEROUS_RE = /<\/?(?:script|style|iframe|object|embed|svg|math|noscript|template|form|input|textarea|button|select|option|link|meta|base)\b[^>]*>/gi;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;

const ALLOWED_INLINE_AND_BLOCK_TAGS = new Set([
  'a',
  'b',
  'blockquote',
  'br',
  'center',
  'code',
  'del',
  'details',
  'div',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'kbd',
  'li',
  'mark',
  'ol',
  'p',
  'picture',
  'pre',
  's',
  'source',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
]);

const VOID_HTML_TAGS = new Set(['br', 'hr', 'img', 'source']);
const CONTAINER_HTML_TAGS = new Set([
  'div',
  'center',
  'details',
  'summary',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'blockquote',
  'ul',
  'ol',
  'li',
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'pre',
  'hr',
  'br',
  'picture',
  'source',
  'img',
]);

function parseHtmlAttrs(rawAttrs) {
  const attrs = Object.create(null);
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(String(rawAttrs || ''))) !== null) {
    const key = m[1].toLowerCase();
    if (key.startsWith('on')) continue; // Never allow inline event handlers
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[key] = val;
  }
  return attrs;
}

function sanitizeAlignClass(alignRaw) {
  const v = String(alignRaw || '').trim().toLowerCase();
  if (v === 'center') return 'md-align-center';
  if (v === 'right') return 'md-align-right';
  if (v === 'left') return 'md-align-left';
  return '';
}

function sanitizeSafeHref(rawHref) {
  const href = String(rawHref || '').trim();
  if (/^https?:\/\/[^\s"'<>]+$/i.test(href)) return { kind: 'http', href };
  if (/^sidecar:\/\/[^\s"'<>]+$/i.test(href)) return { kind: 'sidecar', href };
  if (/^customization:\/\/[^\s"'<>]+$/i.test(href)) return { kind: 'customization', href };
  return null;
}

function sanitizeAllowedTag(fullMatch, isClosing, rawTagName, rawAttrs) {
  const tag = String(rawTagName || '').toLowerCase();
  if (!ALLOWED_INLINE_AND_BLOCK_TAGS.has(tag)) return null;

  // `<picture>` and `<source>` are transparent wrappers around `<img>`
  if (tag === 'picture' || tag === 'source') return '';

  if (isClosing) {
    if (VOID_HTML_TAGS.has(tag)) return '';
    if (tag === 'center') return '</div>';
    if (tag === 'table') return '</table></div>';
    if (/^h[1-6]$/.test(tag)) {
      const lvl = Math.min(6, Number(tag[1]) + 1);
      return `</h${lvl}>`;
    }
    return `</${tag}>`;
  }

  const attrs = parseHtmlAttrs(rawAttrs);

  if (tag === 'br') return '<br />';
  if (tag === 'hr') return '<hr class="md-hr" />';

  if (tag === 'img') {
    const alt = String(attrs.alt || attrs.title || '').trim();
    return alt ? `<span class="md-img-alt">[${escapeHtml(alt)}]</span>` : '';
  }

  if (tag === 'center') return '<div class="md-html-div md-align-center">';

  if (tag === 'div') {
    const cls = sanitizeAlignClass(attrs.align);
    return cls ? `<div class="md-html-div ${cls}">` : '<div class="md-html-div">';
  }

  if (tag === 'p') {
    const cls = sanitizeAlignClass(attrs.align);
    return cls ? `<p class="md-p ${cls}">` : '<p class="md-p">';
  }

  if (tag === 'details') {
    const isOpen = Object.prototype.hasOwnProperty.call(attrs, 'open');
    return isOpen ? '<details class="md-details" open>' : '<details class="md-details">';
  }

  if (tag === 'summary') return '<summary class="md-summary">';
  if (tag === 'kbd') return '<kbd class="md-kbd">';
  if (tag === 'code') return '<code class="md-code">';
  if (tag === 'pre') return '<pre class="md-pre">';
  if (tag === 'blockquote') return '<blockquote class="md-quote">';
  if (tag === 'ul') return '<ul class="md-ul">';
  if (tag === 'ol') return '<ol class="md-ol">';
  if (tag === 'table') return '<div class="md-table-wrap"><table class="md-table">';

  if (tag === 'th' || tag === 'td') {
    const parts = [];
    const cls = sanitizeAlignClass(attrs.align);
    if (cls) parts.push(`class="${cls}"`);
    if (/^\d{1,3}$/.test(String(attrs.colspan || ''))) parts.push(`colspan="${attrs.colspan}"`);
    if (/^\d{1,3}$/.test(String(attrs.rowspan || ''))) parts.push(`rowspan="${attrs.rowspan}"`);
    return parts.length ? `<${tag} ${parts.join(' ')}>` : `<${tag}>`;
  }

  if (/^h[1-6]$/.test(tag)) {
    const origLvl = Number(tag[1]);
    const lvl = Math.min(6, origLvl + 1);
    const cls = sanitizeAlignClass(attrs.align);
    return `<h${lvl} class="md-h md-h${origLvl}${cls ? ' ' + cls : ''}">`;
  }

  if (tag === 'a') {
    const parsed = sanitizeSafeHref(attrs.href);
    if (!parsed) return '<span class="md-link-disabled">';
    const safeHref = escapeHtml(parsed.href);
    if (parsed.kind === 'sidecar') {
      const label = escapeHtml(attrs.title || parsed.href);
      return `<button type="button" class="md-pill-btn" data-action="open-uri-pane" data-uri="${safeHref}" data-label="${label}" title="打开 Sidebar 侧边栏 / Open Sidebar">`;
    }
    if (parsed.kind === 'customization') {
      return `<span class="md-code" title="${safeHref}">`;
    }
    const titleAttr = attrs.title ? ` title="${escapeHtml(attrs.title)}"` : '';
    return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="md-link"${titleAttr}>`;
  }

  // Remaining safe inline/structural tags: strong, b, em, i, u, del, s, sub, sup, mark, span, thead, tbody, tfoot, tr, li
  return `<${tag}>`;
}

function formatEmphasis(text) {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
}

function formatInline(rawLine) {
  const fragments = [];
  const rawTokens = [];
  const stash = (html, rawText = '') => {
    const idx = fragments.length;
    fragments.push(html);
    rawTokens.push(rawText);
    return '\u0000' + idx + '\u0000';
  };
  const restoreHtml = (str) => {
    let cur = str;
    for (let pass = 0; pass < 4 && cur.includes('\u0000'); pass++) {
      cur = cur.replace(/\u0000(\d+)\u0000/g, (_m, index) => fragments[index] ?? '');
    }
    return cur;
  };
  const restorePlain = (str) =>
    str.replace(/\u0000(\d+)\u0000/g, (_m, index) => escapeHtml(rawTokens[index] ?? ''));

  // 1. Strip dangerous tags (and their inner content for script/style/etc.) and HTML comments.
  let work = String(rawLine || '')
    .replace(/\u0000/g, '')
    .replace(HTML_COMMENT_RE, '')
    .replace(STRIP_WITH_CONTENT_RE, '')
    .replace(STRIP_SELF_OR_UNPAIRED_DANGEROUS_RE, '');

  // 2. Stash inline code spans FIRST so HTML/Markdown inside backticks stays verbatim.
  work = work.replace(/`([^`]+)`/g, (_m, code) =>
    stash(`<code class="md-code">${escapeHtml(code)}</code>`, '`' + code + '`'),
  );

  // 3. Convert `<a href="sidecar://...">text</a>` and `<a href="customization://...">text</a>` pairs cleanly
  //    before generic tag tokenization so closing tags match their rewritten elements (`</button>` / `</span>`).
  work = work.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_m, rawAttrs, inner) => {
    const attrs = parseHtmlAttrs(rawAttrs);
    const parsed = sanitizeSafeHref(attrs.href);
    const renderedInner = formatInline(inner);
    if (!parsed) return stash(renderedInner);
    const safeHref = escapeHtml(parsed.href);
    if (parsed.kind === 'sidecar') {
      const plainLabel = escapeHtml(String(inner || '').replace(/<[^>]*>/g, '').trim() || parsed.href);
      return stash(
        `<button type="button" class="md-pill-btn" data-action="open-uri-pane" data-uri="${safeHref}" data-label="${plainLabel}" title="打开 Sidebar 侧边栏 / Open Sidebar">${renderedInner}</button>`,
      );
    }
    if (parsed.kind === 'customization') {
      return stash(`<span class="md-code" title="${safeHref}">${renderedInner}</span>`);
    }
    const titleAttr = attrs.title ? ` title="${escapeHtml(attrs.title)}"` : '';
    return stash(
      `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="md-link"${titleAttr}>${renderedInner}</a>`,
    );
  });

  // 4. Stash allowlisted HTML tags; unrecognized angle-bracket tokens like `<owner>` stay raw and get escaped below.
  work = work.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^<>]*?)(\/?)>/g, (full, slash, tagName, rawAttrs) => {
    const sanitized = sanitizeAllowedTag(full, Boolean(slash), tagName, rawAttrs);
    if (sanitized === null) return full;
    return stash(sanitized);
  });

  // 5. Escape all remaining raw text, then process Markdown links, images, and emphasis.
  const escaped = escapeHtml(work);
  const inline =
    /\[!\[([^\]]*)\]\([^\s)]*\)\]\((https?:\/\/[^\s)]+)\)|!\[([^\]]*)\]\([^)]+\)|\[([^\]]+)\]\((https?:\/\/[^\s)]+|sidecar:\/\/[^\s)]+|customization:\/\/[^\s)]+)\)/g;
  const text = escaped.replace(inline, (_match, badge, destination, alt, label, url) => {
    if (alt !== undefined) return stash(alt ? `<span class="md-img-alt">[${alt}]</span>` : '');
    const href = destination || url;
    const body = badge !== undefined ? badge || href : restoreHtml(formatEmphasis(label));
    const plainLabel = restorePlain(label || href);
    if (href.startsWith('sidecar://')) {
      return stash(
        `<button type="button" class="md-pill-btn" data-action="open-uri-pane" data-uri="${href}" data-label="${plainLabel}" title="打开 Sidebar 侧边栏 / Open Sidebar">${body}</button>`,
      );
    }
    if (href.startsWith('customization://')) return stash(`<span class="md-code" title="${href}">${body}</span>`);
    return stash(`<a href="${href}" target="_blank" rel="noopener noreferrer" class="md-link">${body}</a>`);
  });

  return restoreHtml(formatEmphasis(text));
}

function isPureHtmlBlockLine(trimmed) {
  if (!trimmed.startsWith('<') || !trimmed.endsWith('>')) return false;
  const m = /^<\/?([a-zA-Z][a-zA-Z0-9]*)\b/.exec(trimmed);
  if (!m) return false;
  return CONTAINER_HTML_TAGS.has(m[1].toLowerCase());
}

function isTableSeparator(line) {
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(line);
}

function splitTableRow(line) {
  return line
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

export function renderSafeMarkdown(rawMd, emptyText = '暂无 README 文档 / No README provided.') {
  const src = String(rawMd || '').trim();
  if (!src) return `<p class="md-empty muted">${escapeHtml(emptyText)}</p>`;

  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inCode = false;
  let codeLang = '';
  let codeBuf = [];
  let listType = ''; // '' | 'ul' | 'ol'
  let inHtmlComment = false;
  let inStrippedBlock = ''; // '' | 'script' | 'style' | 'iframe' | ...

  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = '';
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (trimmed.startsWith('```')) {
      closeList();
      if (!inCode) {
        inCode = true;
        codeLang = trimmed.slice(3).trim().slice(0, 24);
        codeBuf = [];
      } else {
        const langBadge = codeLang ? `<div class="md-code-lang">${escapeHtml(codeLang)}</div>` : '';
        out.push(
          `<div class="md-pre-wrap">${langBadge}<pre class="md-pre"><code>${escapeHtml(codeBuf.join('\n'))}</code></pre></div>`,
        );
        inCode = false;
        codeLang = '';
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(rawLine);
      continue;
    }

    // Track multi-line HTML comments outside fenced code blocks
    if (inHtmlComment) {
      if (trimmed.includes('-->')) inHtmlComment = false;
      continue;
    }
    if (trimmed.startsWith('<!--')) {
      if (!trimmed.includes('-->')) inHtmlComment = true;
      continue;
    }

    // Track multi-line dangerous blocks (<script>, <style>, <iframe>, <svg>, etc.)
    if (inStrippedBlock) {
      const endRe = new RegExp(`<\\/${inStrippedBlock}\\s*>`, 'i');
      if (endRe.test(trimmed)) inStrippedBlock = '';
      continue;
    }
    const dangerousStart = /^<(script|style|iframe|object|embed|svg|math|noscript|template)\b/i.exec(trimmed);
    if (dangerousStart) {
      const tag = dangerousStart[1].toLowerCase();
      const endRe = new RegExp(`<\\/${tag}\\s*>`, 'i');
      if (!endRe.test(trimmed)) inStrippedBlock = tag;
      continue;
    }

    if (!trimmed) {
      closeList();
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      closeList();
      out.push('<hr class="md-hr" />');
      continue;
    }

    // Headings
    const hMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (hMatch) {
      closeList();
      const lvl = Math.min(6, hMatch[1].length + 1);
      out.push(`<h${lvl} class="md-h md-h${hMatch[1].length}">${formatInline(hMatch[2])}</h${lvl}>`);
      continue;
    }

    // Pure HTML block/container lines (`<div align="center">`, `<details>`, `<summary>...</summary>`, `<table>`, `<img .../>`, etc.)
    if (isPureHtmlBlockLine(trimmed)) {
      closeList();
      const rendered = formatInline(trimmed);
      if (rendered) out.push(rendered);
      continue;
    }

    // GFM Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1].trim())) {
      closeList();
      const headers = splitTableRow(trimmed);
      i += 1; // skip separator
      const rows = [];
      while (i + 1 < lines.length && lines[i + 1].trim().includes('|') && lines[i + 1].trim() !== '') {
        i += 1;
        rows.push(splitTableRow(lines[i].trim()));
      }
      const headHtml = `<thead><tr>${headers.map((c) => `<th>${formatInline(c)}</th>`).join('')}</tr></thead>`;
      const bodyHtml = rows.length
        ? `<tbody>${rows
            .map((r) => `<tr>${headers.map((_h, idx) => `<td>${formatInline(r[idx] || '')}</td>`).join('')}</tr>`)
            .join('')}</tbody>`
        : '';
      out.push(`<div class="md-table-wrap"><table class="md-table">${headHtml}${bodyHtml}</table></div>`);
      continue;
    }

    // Unordered list (including task checkboxes)
    const ulMatch = /^[-*+]\s+(.*)$/.exec(trimmed);
    if (ulMatch) {
      if (listType !== 'ul') {
        closeList();
        out.push('<ul class="md-ul">');
        listType = 'ul';
      }
      const itemBody = ulMatch[1];
      const taskMatch = /^\[(x|X| )\]\s+(.*)$/.exec(itemBody);
      if (taskMatch) {
        const checked = taskMatch[1].toLowerCase() === 'x';
        out.push(
          `<li class="md-task"><span class="md-check ${checked ? 'is-checked' : ''}">${checked ? '✓' : ''}</span><span>${formatInline(taskMatch[2])}</span></li>`,
        );
      } else {
        out.push(`<li>${formatInline(itemBody)}</li>`);
      }
      continue;
    }

    // Ordered list
    const olMatch = /^\d+\.\s+(.*)$/.exec(trimmed);
    if (olMatch) {
      if (listType !== 'ol') {
        closeList();
        out.push('<ol class="md-ol">');
        listType = 'ol';
      }
      out.push(`<li>${formatInline(olMatch[1])}</li>`);
      continue;
    }

    closeList();
    if (trimmed.startsWith('>')) {
      out.push(`<blockquote class="md-quote">${formatInline(trimmed.replace(/^>\s?/, ''))}</blockquote>`);
    } else {
      out.push(`<p class="md-p">${formatInline(trimmed)}</p>`);
    }
  }

  closeList();
  if (inCode && codeBuf.length) {
    out.push(`<div class="md-pre-wrap"><pre class="md-pre"><code>${escapeHtml(codeBuf.join('\n'))}</code></pre></div>`);
  }
  return out.join('\n');
}
