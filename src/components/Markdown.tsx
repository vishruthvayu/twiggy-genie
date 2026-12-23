import React from "react";

// Tiny zero-dependency Markdown formatter for assistant bubbles.
// Renders bold, inline code, bullet lists and line breaks as React nodes —
// never via dangerouslySetInnerHTML.
function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const token = m[0];
    if (token.startsWith("`")) {
      nodes.push(
        <code
          key={`${keyPrefix}-c${i++}`}
          style={{ background: "#f0eeea", borderRadius: 4, padding: "1px 4px", fontFamily: "monospace", fontSize: "0.92em" }}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      nodes.push(
        <strong key={`${keyPrefix}-b${i++}`}>{renderInline(token.slice(2, -2), `${keyPrefix}-b${i}`)}</strong>,
      );
    }
    last = m.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let bullets: string[] = [];
  const flushBullets = (key: string) => {
    if (!bullets.length) return;
    blocks.push(
      <ul key={key} style={{ margin: "4px 0", paddingLeft: 20 }}>
        {bullets.map((b, i) => (
          <li key={i} style={{ margin: "2px 0" }}>{renderInline(b, `${key}-${i}`)}</li>
        ))}
      </ul>,
    );
    bullets = [];
  };
  lines.forEach((line, idx) => {
    const bm = line.match(/^\s*[-*•]\s+(.*)$/);
    if (bm) {
      bullets.push(bm[1]);
      return;
    }
    flushBullets(`ul-${idx}`);
    if (line.trim() === "") {
      blocks.push(<div key={`br-${idx}`} style={{ height: 6 }} />);
    } else {
      blocks.push(<div key={`p-${idx}`}>{renderInline(line, `l-${idx}`)}</div>);
    }
  });
  flushBullets("ul-end");
  return <>{blocks}</>;
}
