import { useEffect, useState, type ReactNode } from "react";
import {
  File,
  FileArchive,
  FileCode,
  FileHeadphone,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideoCamera,
  type LucideIcon,
} from "lucide-react";
import type { Card } from "../../shared/types";
import { assetUrl, rawUrl } from "../lib/api";
import { highlight } from "../lib/highlight";

export type FileCategory = "image" | "video" | "audio" | "pdf" | "code" | "text" | "sheet" | "archive" | "font" | "other";

const CODE_EXT = new Set([
  "js", "jsx", "ts", "tsx", "mjs", "cjs", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cpp", "hpp",
  "cs", "php", "sh", "bash", "zsh", "ps1", "css", "scss", "html", "xml", "json", "yaml", "yml", "toml", "sql", "lua",
]);
const TEXT_EXT = new Set(["txt", "md", "markdown", "log", "csv", "tsv", "ini", "env", "rtf"]);
const SHEET_EXT = new Set(["xls", "xlsx", "numbers", "ods"]);
const ARCHIVE_EXT = new Set(["zip", "tar", "gz", "tgz", "rar", "7z", "bz2", "xz"]);
const FONT_EXT = new Set(["ttf", "otf", "woff", "woff2"]);
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico"]);
const VIDEO_EXT = new Set(["mp4", "mov", "webm", "mkv", "avi", "m4v"]);
const AUDIO_EXT = new Set(["mp3", "wav", "ogg", "m4a", "flac", "aac"]);

const ICONS: Record<FileCategory, LucideIcon> = {
  image: FileImage,
  video: FileVideoCamera,
  audio: FileHeadphone,
  pdf: FileText,
  code: FileCode,
  text: FileText,
  sheet: FileSpreadsheet,
  archive: FileArchive,
  font: FileType,
  other: File,
};

const WORDS: Record<FileCategory, string> = {
  image: "image",
  video: "video",
  audio: "audio",
  pdf: "document",
  code: "source",
  text: "text",
  sheet: "spreadsheet",
  archive: "archive",
  font: "font",
  other: "file",
};

export function fileName(card: Card) {
  if (card.title && card.title !== "Untitled") return card.title;
  return (card.path || "").split(/[\\/]/).pop() || "Untitled";
}

export function fileExt(name: string) {
  const match = /\.([a-z0-9]+)$/i.exec(name);
  return match ? match[1].toLowerCase() : "";
}

export function fileCategory(mime: string | undefined, name: string): FileCategory {
  const ext = fileExt(name);
  const type = (mime || "").toLowerCase();
  if (type === "application/pdf" || ext === "pdf") return "pdf";
  if (type.startsWith("image/") || IMAGE_EXT.has(ext)) return "image";
  if (type.startsWith("video/") || VIDEO_EXT.has(ext)) return "video";
  if (type.startsWith("audio/") || AUDIO_EXT.has(ext)) return "audio";
  if (CODE_EXT.has(ext) || type === "application/json" || type.includes("javascript")) return "code";
  if (type.startsWith("text/") || TEXT_EXT.has(ext)) return "text";
  if (SHEET_EXT.has(ext) || type.includes("spreadsheet")) return "sheet";
  if (ARCHIVE_EXT.has(ext) || type.includes("zip")) return "archive";
  if (FONT_EXT.has(ext) || type.startsWith("font/")) return "font";
  return "other";
}

export function fileSource(card: Card) {
  if (card.assetId) return assetUrl(card.assetId);
  if (card.path) return rawUrl(card.path);
  return "";
}

export function FileIcon({ category, size = 28 }: { category: FileCategory; size?: number }) {
  const Icon = ICONS[category];
  return (
    <span className="file-icon" data-category={category}>
      <Icon size={size} strokeWidth={1.5} />
    </span>
  );
}

export function fileLabel(category: FileCategory, name: string) {
  const ext = fileExt(name);
  if (category === "pdf") return "PDF document";
  return ext ? `${ext.toUpperCase()} ${WORDS[category]}` : WORDS[category][0].toUpperCase() + WORDS[category].slice(1);
}

export function FilePreview({ card, category }: { card: Card; category: FileCategory }) {
  const src = fileSource(card);
  const name = fileName(card);
  if (!src) return <PreviewMessage>No file to preview.</PreviewMessage>;
  switch (category) {
    case "image":
      return <img className="file-preview-media" src={src} alt={name} />;
    case "video":
      return <video className="file-preview-media" src={src} controls />;
    case "audio":
      return (
        <div className="file-preview-center">
          <audio src={src} controls />
        </div>
      );
    case "pdf":
      return <iframe className="file-preview-frame" src={src} title={name} />;
    case "code":
    case "text":
      return <TextPreview src={src} language={category === "code" ? fileExt(name) : undefined} />;
    default:
      return (
        <PreviewMessage>
          No preview for this file type.{" "}
          <a href={src} target="_blank" rel="noreferrer">
            Open it
          </a>
        </PreviewMessage>
      );
  }
}

const TEXT_LIMIT = 200_000;

function TextPreview({ src, language }: { src: string; language?: string }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancel = false;
    setText(null);
    setFailed(false);
    fetch(src)
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error(response.statusText))))
      .then((body) => {
        if (!cancel) setText(body.length > TEXT_LIMIT ? `${body.slice(0, TEXT_LIMIT)}\n…` : body);
      })
      .catch(() => {
        if (!cancel) setFailed(true);
      });
    return () => {
      cancel = true;
    };
  }, [src]);
  if (failed) return <PreviewMessage>Could not load this file.</PreviewMessage>;
  if (text === null) return <PreviewMessage>Loading…</PreviewMessage>;
  if (!language) return <pre className="file-preview-text">{text}</pre>;
  return (
    <pre className="file-preview-text">
      <code dangerouslySetInnerHTML={{ __html: highlight(text, language) }} />
    </pre>
  );
}

function PreviewMessage({ children }: { children: ReactNode }) {
  return <div className="file-preview-center file-preview-message">{children}</div>;
}
