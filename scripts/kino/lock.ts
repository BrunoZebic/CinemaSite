import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { KinoError } from "./errors";

/** The run that holds the lock, or null if there is none or it is gone. */
function readHolder(lockPath: string): number | null {
  try {
    const text = readFileSync(lockPath, "utf8").trim();
    // An empty or damaged lock says nothing. As a number it could be 0 or less,
    // which kill() takes for a group of processes that always exists.
    if (!/^[1-9]\d*$/.test(text)) {
      return null;
    }
    process.kill(Number(text), 0);
    return Number(text);
  } catch {
    return null;
  }
}

/** Keeps two runs from working on the same film. Returns the unlock function. */
export function lockFolder(dir: string): () => void {
  const lockPath = path.join(dir, "lock");
  const holder = readHolder(lockPath);
  if (holder) {
    throw new KinoError(
      `This film is already being prepared by another run (process ${holder}). If no other run is open, delete ${lockPath}.`,
    );
  }
  rmSync(lockPath, { force: true });
  writeFileSync(lockPath, String(process.pid), { flag: "wx" });
  return () => rmSync(lockPath, { force: true });
}
