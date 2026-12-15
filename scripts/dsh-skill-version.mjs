export function declaredSkillVersion(document, data, isAlias) {
  const resolve = node => isAlias(node) ? node.resolve(document) : node;
  const metadata = resolve(document.get('metadata', true));
  for (const [node, value] of [[metadata?.get?.('version', true), data?.metadata?.version], [document.get('version', true), data?.version]]) {
    const label = typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? resolve(node)?.source : null;
    if (typeof label === 'string' && label.trim()) return label.trim();
  }
  return null;
}

// Use the same frontmatter in the desktop document worker and the DSH Host.
// A numeric YAML version such as 1.0 must keep its original spelling.
export function skillVersionFromContent(content, { parseDocument, isAlias }) {
  const frontmatter = content.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)?.[1];
  if (!frontmatter) return null;
  const document = parseDocument(frontmatter);
  if (document.errors.length) return null;
  return declaredSkillVersion(document, document.toJS({ maxAliasCount: 50 }), isAlias);
}
