import fs from "node:fs";
import path from "node:path";
import type { CanvasFile, Card, Session, SessionSummary, Settings } from "../shared/types.js";
import { DEFAULT_SETTINGS, emptyCanvas, nowIso, uid } from "../shared/types.js";
import { ensureCardHistory } from "../shared/history.js";

interface AssetRecord {
  file: string;
  mime: string;
  name: string;
}

export class Store {
  readonly root: string;
  readonly dir: string;
  private readonly canvasPath: string;
  private readonly settingsPath: string;
  private readonly sessionsDir: string;
  private readonly assetsDir: string;
  private readonly assetIndexPath: string;

  constructor(root: string) {
    this.root = path.resolve(root);
    this.dir = path.join(this.root, ".aicanvas");
    this.canvasPath = path.join(this.dir, "canvas.json");
    this.settingsPath = path.join(this.dir, "settings.json");
    this.sessionsDir = path.join(this.dir, "sessions");
    this.assetsDir = path.join(this.dir, "assets");
    this.assetIndexPath = path.join(this.dir, "assets.json");
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    fs.mkdirSync(this.assetsDir, { recursive: true });
  }

  loadCanvas(): CanvasFile {
    if (!fs.existsSync(this.canvasPath)) return emptyCanvas();
    try {
      const parsed = JSON.parse(fs.readFileSync(this.canvasPath, "utf8")) as CanvasFile;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.cards)) throw new Error("bad canvas");
      return {
        version: 1,
        cards: parsed.cards.filter((card): card is Card => Boolean(card) && typeof card === "object").map((card) => ensureCardHistory(card)),
        viewport: parsed.viewport ?? { x: 0, y: 0, zoom: 1 },
      };
    } catch {
      const backup = `${this.canvasPath}.bak`;
      try {
        fs.renameSync(this.canvasPath, backup);
      } catch {
        /* ignore */
      }
      return emptyCanvas();
    }
  }

  saveCanvas(canvas: CanvasFile) {
    writeJson(this.canvasPath, canvas);
  }

  loadSettings(): Settings {
    if (!fs.existsSync(this.settingsPath)) return { ...DEFAULT_SETTINGS };
    try {
      const parsed = JSON.parse(fs.readFileSync(this.settingsPath, "utf8")) as Partial<Settings>;
      return { ...DEFAULT_SETTINGS, ...parsed };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  saveSettings(settings: Settings) {
    writeJson(this.settingsPath, settings);
  }

  listSessions(): SessionSummary[] {
    return fs
      .readdirSync(this.sessionsDir)
      .filter((file) => file.endsWith(".json"))
      .map((file) => {
        const session = JSON.parse(fs.readFileSync(path.join(this.sessionsDir, file), "utf8")) as Session;
        return {
          id: session.id,
          title: session.title,
          updatedAt: session.updatedAt,
          claudeSessionId: session.claudeSessionId,
        };
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  loadSession(id: string): Session | null {
    assertId(id);
    const file = path.join(this.sessionsDir, `${id}.json`);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8")) as Session;
  }

  saveSession(session: Session) {
    assertId(session.id);
    writeJson(path.join(this.sessionsDir, `${session.id}.json`), session);
  }

  createSession(): Session {
    const stamp = nowIso();
    const session: Session = {
      id: uid("sess"),
      title: "New chat",
      messages: [],
      createdAt: stamp,
      updatedAt: stamp,
    };
    this.saveSession(session);
    return session;
  }

  deleteSession(id: string) {
    assertId(id);
    fs.rmSync(path.join(this.sessionsDir, `${id}.json`), { force: true });
  }

  saveAsset(bytes: Buffer, filename: string, mime: string): AssetRecord & { id: string } {
    const id = uid("asset");
    const ext = path.extname(filename).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 8);
    const file = `${id}${ext}`;
    fs.writeFileSync(path.join(this.assetsDir, file), bytes);
    const index = this.assetIndex();
    index[id] = { file, mime, name: path.basename(filename).slice(0, 180) };
    writeJson(this.assetIndexPath, index);
    return { id, file, mime, name: index[id].name };
  }

  assetInfo(id: string): (AssetRecord & { absolute: string }) | null {
    if (!/^[\w-]+$/.test(id)) return null;
    const record = this.assetIndex()[id];
    if (!record) return null;
    const absolute = path.join(this.assetsDir, record.file);
    if (!absolute.startsWith(this.assetsDir)) return null;
    if (!fs.existsSync(absolute)) return null;
    return { ...record, absolute };
  }

  private assetIndex(): Record<string, AssetRecord> {
    if (!fs.existsSync(this.assetIndexPath)) return {};
    try {
      return JSON.parse(fs.readFileSync(this.assetIndexPath, "utf8")) as Record<string, AssetRecord>;
    } catch {
      return {};
    }
  }
}

export function resolveProjectFile(projectDir: string, requested: string): string | null {
  if (!requested || requested.includes("\0")) return null;
  const root = fs.realpathSync(projectDir);
  const expanded = requested.startsWith("~/")
    ? path.join(process.env.HOME || "", requested.slice(2))
    : requested;
  const absolute = path.resolve(root, expanded);
  let real: string;
  try {
    real = fs.realpathSync(absolute);
  } catch {
    return null;
  }
  const relative = path.relative(root, real);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  if (relative.split(path.sep).includes(".aicanvas")) return null;
  if (!fs.statSync(real).isFile()) return null;
  return real;
}

function assertId(id: string) {
  if (!/^[\w-]+$/.test(id)) throw new Error("Invalid id");
}

function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}
