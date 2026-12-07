import 'server-only';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pkg from '../../package.json';
import { forViewer, parseWhatsNew, type Release } from './whatsNew';

/** The running version (package.json; the newest whats-new entry must match, see whatsNew.test.ts). */
export const APP_VERSION: string = pkg.version;

let cache: Release[] | null = null;

/**
 * docs/whats-new.md, parsed once per process. The image ships the whole repo (Dockerfile `COPY . .`), so the file is
 * read from the working directory; a missing file just means no notes.
 * @param admin Whether to include the "For admins" sections.
 */
export function whatsNew(admin: boolean): Release[] {
  if (!cache) {
    let md = '';
    try {
      md = readFileSync(path.join(process.cwd(), 'docs', 'whats-new.md'), 'utf8');
    } catch {
      // no notes shipped
    }
    cache = parseWhatsNew(md).releases;
  }
  return forViewer(cache, admin);
}
