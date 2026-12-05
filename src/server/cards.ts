import path from "node:path";
import type { Card, CardKind, CardProvenance } from "../shared/types.js";
import { cardSize, nowIso, uid } from "../shared/types.js";
import { initialHistory, provenanceSource } from "../shared/history.js";

export interface NewCardInput {
  kind: CardKind;
  title: string;
  content?: string;
  language?: string;
  url?: string;
  path?: string;
  mime?: string;
  assetId?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  sourceMessageId?: string;
  provenance?: CardProvenance;
}

export function createCard(input: NewCardInput, existing: Card[]): Card {
  const size = cardSize(input.kind);
  const width = input.width ?? size.width;
  const height = input.height ?? size.height;
  const position =
    input.x != null && input.y != null
      ? { x: input.x, y: input.y }
      : nextPosition(existing, width, height);
  const stamp = nowIso();
  return {
    id: uid("card"),
    kind: input.kind,
    title: input.title.slice(0, 200) || "Untitled",
    content: input.content,
    language: input.language,
    url: input.url,
    path: input.path,
    mime: input.mime,
    assetId: input.assetId,
    x: position.x,
    y: position.y,
    width,
    height,
    sourceMessageId: input.sourceMessageId,
    createdAt: stamp,
    updatedAt: stamp,
    history: initialHistory({
      at: stamp,
      actor: input.provenance?.actor ?? "user",
      origin: input.provenance?.origin ?? "unknown",
      source: provenanceSource(input.provenance, input.sourceMessageId),
    }),
  };
}

export function nextPosition(existing: Pick<Card, "x" | "y" | "width" | "height">[], width: number, height: number) {
  const gap = 28;
  for (let row = 0; row < 40; row++) {
    for (let col = 0; col < 4; col++) {
      const x = 48 + col * (420 + gap);
      const y = 48 + row * (height + gap);
      const candidate = { x, y, width, height };
      const overlaps = existing.some((card) => rectsOverlap(card, candidate));
      if (!overlaps) return { x, y };
    }
  }
  return { x: 48, y: 48 + existing.length * 36 };
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export function normalizeProjectPath(projectDir: string, inputPath: string): string {
  const expanded = inputPath.startsWith("~/")
    ? path.join(process.env.HOME || "", inputPath.slice(2))
    : inputPath;
  const absolute = path.resolve(projectDir, expanded);
  const relative = path.relative(projectDir, absolute);
  if (relative === "") return ".";
  if (!relative.startsWith("..") && !path.isAbsolute(relative)) return relative.split(path.sep).join("/");
  return absolute;
}

export function findDuplicate(cards: Card[], kind: CardKind, url?: string, filePath?: string): Card | undefined {
  if (kind === "link" && url) return cards.find((card) => card.kind === "link" && card.url === url);
  if ((kind === "file" || kind === "image" || kind === "video") && filePath) {
    return cards.find((card) => card.path === filePath && (card.kind === kind || card.kind === "file"));
  }
  return undefined;
}

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

export function pathFromWriteTool(name: string, input: unknown): string | null {
  if (!WRITE_TOOLS.has(name) || !input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  const value = record.file_path ?? record.path ?? record.notebook_path;
  return typeof value === "string" && value.trim() ? value : null;
}
