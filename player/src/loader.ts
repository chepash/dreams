import { DATA } from "./data";

const RETRIES = 2;

async function download(path: string, signal: AbortSignal, onBytes: (received: number) => void): Promise<Blob> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(`${DATA}/${path}`, { signal });
      if (!response.ok) throw new Error(`${path}: ${response.status}`);
      const reader = response.body!.getReader();
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let received = 0;
      onBytes(0);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return new Blob(chunks);
        chunks.push(value);
        onBytes(received += value.length);
      }
    } catch (error) {
      if (signal.aborted || attempt >= RETRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

/** Downloads every file (path -> size in bytes) and reports the bytes received; fails if any file does. */
export async function downloadAll(files: Record<string, number>, signal: AbortSignal,
                                  onProgress: (received: number, total: number) => void): Promise<Map<string, Blob>> {
  const total = Object.values(files).reduce((a, b) => a + b, 0);
  const received = new Map<string, number>();
  const entries = await Promise.all(Object.keys(files).map(async (path) => {
    const blob = await download(path, signal, (bytes) => {
      received.set(path, bytes);
      onProgress([...received.values()].reduce((a, b) => a + b, 0), total);
    });
    return [path, blob] as const;
  }));
  return new Map(entries);
}
