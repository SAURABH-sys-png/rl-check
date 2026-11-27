// Decides whether a commit was AI-assisted. Returns the tool name, or ''.
//
// Only commits that say so can be caught: a Co-authored-by trailer, a
// "Generated with ..." line, or an author name like "Name (aider)". Code an AI
// wrote that you committed under your own name with no trailer looks exactly
// like code you typed.

const TRAILER_RX = /^[ \t]*co-authored-by:[ \t]*(.+?)[ \t]*$/gim;

function toolFor(text, tools, field) {
  if (!text) return '';
  for (const t of tools || []) {
    const rx = t[field];
    if (rx && rx.test(text)) return t.name;
  }
  return '';
}

export function detectAI({ message = '', authorName = '', coAuthors = [] } = {}, ai) {
  if (!ai || ai.enabled === false) return '';
  const tools = ai.tools || [];

  // 1) Co-authors: trailers in the message plus GitHub's parsed list.
  const candidates = [];
  for (const m of String(message).matchAll(TRAILER_RX)) candidates.push(m[1]);
  for (const a of coAuthors || []) {
    if (!a) continue;
    candidates.push(`${a.name || ''} <${a.email || ''}>${a.login ? ` @${a.login}` : ''}`);
  }
  for (const c of candidates) {
    const t = toolFor(c, tools, 'coauthor');
    if (t) return t;
  }
  if (ai.flagBotCoAuthors && candidates.some((c) => /\[bot\]/i.test(c))) return 'Bot';

  // 2) Markers in the message body.
  for (const mk of ai.messageMarkers || []) {
    const m = String(message).match(mk.pattern);
    if (!m) continue;
    if (mk.tool) return mk.tool;
    const t = toolFor(m[1] ?? m[0], tools, 'keyword');
    if (t) return t;
  }

  // 3) Author name rewritten by the tool.
  for (const rx of ai.authorNamePatterns || []) {
    const m = String(authorName).match(rx);
    if (m) return toolFor(m[1] ?? m[0], tools, 'keyword') || 'AI';
  }
  return '';
}
