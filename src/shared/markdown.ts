export type MdBlock =
  | { type: "prose"; markdown: string }
  | { type: "code"; language: string; code: string; streaming?: boolean }
  | { type: "mermaid"; code: string; streaming?: boolean }
  | { type: "artifact"; language: "html" | "react"; code: string; streaming?: boolean };

export function splitMarkdown(src: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  const re = /```([^\n`]*)\n([\s\S]*?)```/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(src))) {
    pushProse(blocks, src.slice(last, match.index));
    blocks.push(classifyFence(match[1] ?? "", match[2].replace(/\n$/, ""), false));
    last = match.index + match[0].length;
  }
  const rest = src.slice(last);
  const open = /```([^\n`]*)\n([\s\S]*)$/.exec(rest);
  if (open && open.index != null) {
    pushProse(blocks, rest.slice(0, open.index));
    blocks.push(classifyFence(open[1] ?? "", open[2] ?? "", true));
  } else {
    pushProse(blocks, rest);
  }
  return blocks;
}

function pushProse(blocks: MdBlock[], raw: string) {
  const markdown = raw.trim();
  if (markdown) blocks.push({ type: "prose", markdown });
}

function classifyFence(langRaw: string, code: string, streaming: boolean): MdBlock {
  const language = langRaw.trim().toLowerCase();
  if (language === "mermaid") return { type: "mermaid", code, streaming };
  if (language === "html" || language === "htm") return { type: "artifact", language: "html", code, streaming };
  if (language === "jsx" || language === "tsx" || language === "react") {
    return { type: "artifact", language: "react", code, streaming };
  }
  return { type: "code", language, code, streaming };
}

export function excerptCard(markdown: string): {
  kind: "text" | "code" | "mermaid" | "artifact";
  title: string;
  content: string;
  language?: string;
} {
  const fenced = markdown.match(/^```([^\n`]*)\n([\s\S]*?)\n?```$/);
  if (fenced) {
    const language = (fenced[1] ?? "").trim();
    const content = fenced[2] ?? "";
    if (language === "mermaid") return { kind: "mermaid", title: "Diagram", content, language };
    if (language === "html" || language === "htm") return { kind: "artifact", title: "HTML artifact", content, language: "html" };
    if (language === "jsx" || language === "tsx" || language === "react") {
      return { kind: "artifact", title: "React artifact", content, language: "tsx" };
    }
    const title = content.match(/function\s+([A-Za-z0-9_]+)/)?.[1] || language || "Code";
    return { kind: "code", title, content, language };
  }
  const flat = markdown.replace(/\s+/g, " ").trim();
  return { kind: "text", title: flat.slice(0, 48) || "Excerpt", content: markdown };
}
