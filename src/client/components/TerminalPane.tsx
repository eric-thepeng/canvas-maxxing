import { useEffect, useRef } from "react";
import { getToken } from "../lib/api";

export function TerminalPane({ dark }: { dark: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    let closed = false;
    let term: import("@xterm/xterm").Terminal | null = null;
    let socket: WebSocket | null = null;
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit")]);
      await import("@xterm/xterm/css/xterm.css");
      if (closed || !ref.current) return;
      const terminal = new Terminal({
        cursorBlink: true,
        fontFamily: '"IBM Plex Mono", monospace',
        fontSize: 13,
        theme: dark
          ? { background: "#141210", foreground: "#f6f0e8", cursor: "#e3927a" }
          : { background: "#faf7f3", foreground: "#1d1814", cursor: "#b55238" },
      });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(ref.current);
      fit.fit();
      term = terminal;
      const proto = location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(`${proto}://${location.host}/ws/terminal?token=${encodeURIComponent(getToken())}`);
      socket.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as { type?: string; data?: string; message?: string };
        if (message.type === "data" && message.data) terminal.write(message.data);
        if (message.type === "error") terminal.write(`\r\n${message.message || "Terminal unavailable."}\r\n`);
      };
      terminal.onData((data) => {
        if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "data", data }));
      });
      const onResize = () => {
        fit.fit();
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "resize", cols: terminal.cols, rows: terminal.rows }));
        }
      };
      window.addEventListener("resize", onResize);
      socket.addEventListener("close", () => window.removeEventListener("resize", onResize));
    })();
    return () => {
      closed = true;
      socket?.close();
      term?.dispose();
      if (host) host.replaceChildren();
    };
  }, [dark]);

  return <div ref={ref} className="terminal-host" style={{ flex: 1, minHeight: 0, padding: 8 }} />;
}
