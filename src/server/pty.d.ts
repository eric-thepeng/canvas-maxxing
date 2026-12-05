declare module "node-pty" {
  export interface IPty {
    onData(callback: (data: string) => void): void;
    onExit(callback: (event: { exitCode: number }) => void): void;
    write(data: string): void;
    resize(cols: number, rows: number): void;
    kill(signal?: string): void;
  }

  export function spawn(file: string, args: string[] | string, options: Record<string, unknown>): IPty;
}
