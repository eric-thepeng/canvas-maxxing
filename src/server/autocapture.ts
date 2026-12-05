const EXTENSIONS =
  "ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|java|kt|swift|md|json|css|html|yml|yaml|toml|sh|txt|png|jpg|jpeg|gif|webp|svg|mp4|mov|webm";

const URL_RE = /https?:\/\/[^\s<>"'`]+/g;
const EXT_RE = new RegExp(`\\.(?:${EXTENSIONS})$`, "i");

export function extractRefs(text: string): { urls: string[]; paths: string[] } {
  const urls: string[] = [];
  const withoutUrls = text.replace(URL_RE, (raw) => {
    urls.push(raw.replace(/[),.;:!?]+$/g, ""));
    return " ";
  });

  const paths = new Set<string>();
  for (const match of withoutUrls.matchAll(/`([^`\n]+)`/g)) {
    const value = match[1]?.trim() ?? "";
    if (looksLikePath(value)) paths.add(value);
  }

  const pathRe = new RegExp(
    String.raw`(?:^|[\s("'"])((?:(?:~|\.\.)?\/|\.\/)[^\s"'<>]+|(?:[\w.@-]+\/)+[\w.@-]+\.(?:${EXTENSIONS})|[\w.@-]+\.(?:${EXTENSIONS}))`,
    "gi",
  );
  for (const match of withoutUrls.matchAll(pathRe)) {
    const value = (match[1] ?? "").replace(/[),.;:!?]+$/g, "");
    if (looksLikePath(value)) paths.add(value);
  }

  return { urls: unique(urls), paths: [...paths] };
}

export function looksLikePath(value: string): boolean {
  if (!value || value.length > 400 || /\s/.test(value) || value.includes("://")) return false;
  if (value.startsWith("~/") || value.startsWith("/") || value.startsWith("./") || value.startsWith("../")) {
    return true;
  }
  if (value.includes("/") && EXT_RE.test(value)) return true;
  if (EXT_RE.test(value) && !value.includes(" ")) return true;
  return false;
}

export function linkTitle(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "");
    return `${parsed.hostname}${path}`.slice(0, 80);
  } catch {
    return url.slice(0, 80);
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
