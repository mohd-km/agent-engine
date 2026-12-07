import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';

const TEXT_EXTENSION = /\.(?:txt|md|csv|json|tsv)$/i;
const TEXT_TYPE = /^(?:text\/[^;\s]+|application\/(?:[\w.+-]+\+)?json)(?:\s*;|$)/i;
const PRIVATE_CHANNELS = new Set(['health', 'app-health', 'email', 'public', 'education', 'private']);

export function attachmentExcerpts(attachments = [], root) {
  let directory;
  try {
    directory = root && realpathSync(root);
  } catch {
    // Metadata still works if the local attachment store is unavailable.
  }
  return attachments.slice(0, 6).filter(file => file && typeof file === 'object').map(file => {
    const name = path.win32.basename(String(file.name || file.filename || file.path || ''));
    const type = String(file.type || file.mime || file.mimeType || '').slice(0, 128);
    const metadata = name.replace(/[_-]+/g, ' ').slice(0, 255) + ' ' + type;
    if (!directory || !file.path || !(TEXT_EXTENSION.test(name) || TEXT_TYPE.test(type))) return metadata;

    let fd;
    try {
      const target = realpathSync(path.resolve(directory, file.path));
      const relative = path.relative(directory, target);
      if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return metadata;
      fd = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      if (!fstatSync(fd).isFile()) return metadata;
      const buffer = Buffer.alloc(4096);
      const bytes = readSync(fd, buffer, 0, buffer.length, 0);
      const preview = buffer.toString('utf8', 0, bytes);
      return preview.includes('\0') ? metadata : metadata + '\n' + preview;
    } catch {
      return metadata;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  });
}

function privateSource(source) {
  return source.private === true || [source.app, source.channel].some(value =>
    PRIVATE_CHANNELS.has(String(value ?? '').trim().toLowerCase()));
}

function publicLink(link) {
  if (!link || privateSource(link) || typeof link.id !== 'string' || !link.id.trim() || link.id.length > 200) return;
  return { id: link.id, ...(typeof link.taskId === 'string' && { taskId: link.taskId.slice(0, 200) }) };
}

export async function resolveContext(body, { contextId, relatedContext, lookupRelatedContext, ...source }) {
  if (privateSource(source)) return {};
  if (typeof contextId === 'string' && contextId.trim()) return { contextId };
  if (relatedContext) {
    const link = publicLink(relatedContext);
    return link ? { relatedContext: link } : {};
  }
  const continuation = /\b(?:follow[ -]?up|continue|resume|pick (?:it|this|that) up|take another look|where (?:did we|were we)|same (?:task|thread)|go back to)\b/i;
  if ((!source.app && !source.channel) || !continuation.test(body) || !lookupRelatedContext) return {};
  try {
    const match = await lookupRelatedContext({ text: body, app: source.app, channel: source.channel });
    const link = match?.channel || match?.app ? publicLink(match) : undefined;
    return link ? { relatedContext: link } : {};
  } catch {
    return {};
  }
}

/**
 * Deduplicate injected prompt blocks (context packs, style rules, function headers,
 * feedback hints, or history pointers) so multi-hop runners never double-inject
 * identical instructions or burn duplicate context tokens.
 */
export function dedupePromptBlocks(basePrompt, blocks = []) {
  let result = String(basePrompt ?? '');
  const added = [];
  const skipped = [];

  for (const entry of blocks) {
    if (!entry) continue;
    const key = String(entry.key || '').trim();
    const marker = entry.marker;
    const content = String(entry.content ?? '').trim();
    if (!content) continue;

    const alreadyPresent = marker instanceof RegExp
      ? marker.test(result)
      : typeof marker === 'string' && marker.trim()
        ? result.includes(marker)
        : result.includes(content);

    if (alreadyPresent) {
      skipped.push(key || 'block');
      continue;
    }

    result = result ? `${content}\n\n${result}` : content;
    added.push(key || 'block');
  }

  return { prompt: result, added, skipped };
}
