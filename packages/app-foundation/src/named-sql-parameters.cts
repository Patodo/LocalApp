/**
 * Visit named parameters outside SQL literals, comments, and quoted identifiers.
 * PostgreSQL dollar quotes and type casts are tokens, not parameter references.
 */
export function rewriteNamedParameters(sql: string, parameter: (name: string) => string): string {
  const token = /--[^\r\n]*|\/\*|'(?:[^']|'')*'|"(?:[^"]|"")*"|\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$|::|:([A-Za-z_][A-Za-z_0-9]*)/g;
  let cursor = 0;
  let result = "";
  for (let match = token.exec(sql); match; match = token.exec(sql)) {
    const value = match[0];
    result += sql.slice(cursor, match.index);
    if (value === "/*") {
      const comment = /\/\*|\*\//g;
      comment.lastIndex = token.lastIndex;
      let depth = 1;
      while (depth > 0) {
        const delimiter = comment.exec(sql);
        if (!delimiter) throw new Error("Unterminated SQL block comment");
        depth += delimiter[0] === "/*" ? 1 : -1;
      }
      token.lastIndex = comment.lastIndex;
    } else if (value.startsWith("$")) {
      const end = sql.indexOf(value, token.lastIndex);
      if (end < 0) throw new Error("Unterminated SQL dollar quote");
      token.lastIndex = end + value.length;
    }
    cursor = token.lastIndex;
    result += match[1] === undefined ? sql.slice(match.index, cursor) : parameter(match[1]);
  }
  return result + sql.slice(cursor);
}
