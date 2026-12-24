export interface TaskResourceLink {
  label: string;
  url: string;
}

const RESOURCES_MARKER = "\n\n<!-- CAP_RESOURCES:";
const RESOURCES_END = " -->";

/**
 * Splits a task description into visible body text and structured resource links.
 * Persisting resources inside `tasks.description` avoids a breaking DB schema migration.
 */
export function parseTaskDescriptionAndResources(raw: string | null | undefined): {
  description: string;
  resources: TaskResourceLink[];
} {
  if (!raw) return { description: "", resources: [] };
  const idx = raw.lastIndexOf(RESOURCES_MARKER);
  if (idx === -1) return { description: raw, resources: [] };
  const endIdx = raw.indexOf(RESOURCES_END, idx + RESOURCES_MARKER.length);
  if (endIdx === -1) return { description: raw, resources: [] };

  const jsonText = raw.slice(idx + RESOURCES_MARKER.length, endIdx).trim();
  try {
    const parsed = JSON.parse(jsonText);
    if (!Array.isArray(parsed)) return { description: raw, resources: [] };
    const resources: TaskResourceLink[] = parsed
      .filter(
        (item): item is TaskResourceLink =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof item.url === "string" &&
          item.url.trim().length > 0
      )
      .map((item) => ({
        label: typeof item.label === "string" && item.label.trim() ? item.label.trim() : item.url.trim(),
        url: item.url.trim(),
      }));
    return {
      description: raw.slice(0, idx).trimEnd(),
      resources,
    };
  } catch {
    return { description: raw, resources: [] };
  }
}

/** Combines visible description text and resource links into the storable `tasks.description` string. */
export function serializeTaskDescriptionAndResources(
  description: string,
  resources: TaskResourceLink[]
): string {
  const cleanDesc = description.trim();
  const cleanResources = resources
    .map((r) => ({ label: r.label.trim(), url: r.url.trim() }))
    .filter((r) => r.url.length > 0)
    .map((r) => ({ label: r.label || r.url, url: r.url }));

  if (cleanResources.length === 0) {
    return cleanDesc;
  }
  return `${cleanDesc}${RESOURCES_MARKER}${JSON.stringify(cleanResources)}${RESOURCES_END}`;
}
