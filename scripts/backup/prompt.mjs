// Terminal prompts. Node built-ins only, so keygen.mjs runs before npm ci.
import { createInterface } from 'node:readline/promises';
/** Reads a line from the terminal without echoing it. Rejects when there is no terminal to ask. */
export function askHidden(prompt) {
  const { stdin, stderr } = process;
  if (!stdin.isTTY) return Promise.reject(new Error(`no terminal to ask for: ${prompt.replace(/:\s*$/, '')}`));
  stderr.write(prompt);
  stdin.setEncoding('utf8');
  stdin.setRawMode(true);
  return new Promise((resolve) => {
    let text = '';
    const finish = () => { stdin.setRawMode(false); stdin.off('data', onData); stdin.pause(); stderr.write('\n'); };
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') { finish(); return resolve(text); }
        if (c === '\u0003') { finish(); process.exit(130); } // Ctrl+C
        if (c === '\u007f' || c === '\b') text = text.slice(0, -1);
        else text += c;
      }
    };
    stdin.on('data', onData);
    stdin.resume();
  });
}

/** Reads a visible line from the terminal. Rejects when there is no terminal, so a restore always has a person at it. */
export async function askLine(prompt) {
  if (!process.stdin.isTTY) throw new Error(`no terminal to ask: ${prompt.replace(/:\s*$/, '')}`);
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try { return await rl.question(prompt); } finally { rl.close(); }
}
