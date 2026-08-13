import { normalizeWorkspacePath } from "./tree";
import { generatedStamp } from "../okf";

export function defaultConceptContents(type = "Concept", title = "Untitled", actor = "", at = new Date().toISOString()): string {
  const generated = generatedStamp(actor, at);
  return `---\ntype: ${type}\ntitle: ${title}\ndescription: \nresource: \ntags: []\ngenerated: { by: ${generated.by}, at: ${generated.at} }\nstatus: stable\n---\n\n# ${title}\n`;
}

export function ensureMarkdownPath(path: string): string {
  const normalized = normalizeWorkspacePath(path);
  return normalized.endsWith(".md") ? normalized : `${normalized}.md`;
}

export function destinationForMove(targetFolder: string, sourcePath: string): string {
  const filename = sourcePath.split("/").pop();
  if (!filename) throw new Error("source path has no file name");
  const folder = normalizeWorkspacePath(targetFolder);
  return folder ? `${folder}/${filename}` : filename;
}
