import { extractJsonObject } from "./json.js";

const DSML_MARKER = /<\/?(?:｜{1,2}|\|{1,2})DSML(?:｜{1,2}|\|{1,2})/u;

/**
 * Detects leaked DSML outside an otherwise complete JSON response. DSML is an
 * internal model tool-call representation and must not be executed as text.
 */
export function hasLeakedDsmlMarkup(text: string): boolean {
  const trimmed = text.trim();
  const json = extractJsonObject(trimmed);

  if (json !== undefined && json.length === trimmed.length) {
    return false;
  }

  const uncheckedText = json === undefined ? trimmed : trimmed.slice(json.length).trim();
  return DSML_MARKER.test(uncheckedText);
}
