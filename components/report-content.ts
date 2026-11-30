export function safeReportLink(value: string): string | null {
  if (/[\u0000-\u0020\u007f]/.test(value)) return null;
  if (value.startsWith("#")) return value;
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function isSafeArchitectureDiagram(source: string): boolean {
  return source.length <= 20_000
    && /^\s*(?:graph|flowchart)\s+(?:TB|TD|BT|RL|LR)\b/.test(source)
    && !/%%\s*\{|^\s*---\s*$|<\s*[!/?A-Za-z]|@\s*\{/m.test(source)
    && !/(?:^|[;\r\n])\s*(?:click|style|linkStyle|classDef)\b/i.test(source);
}

export function isSafeDiagramSvg(svg: string): boolean {
  if (/<\?|<!DOCTYPE/i.test(svg)) return false;
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  if (root.localName !== "svg" || root.namespaceURI !== "http://www.w3.org/2000/svg") return false;
  const blocked = new Set(["parsererror", "script", "foreignobject", "iframe", "object", "embed",
    "animate", "animatemotion", "animatetransform", "set"]);
  for (const element of Array.from(doc.getElementsByTagName("*"))) {
    if (element.namespaceURI !== root.namespaceURI || blocked.has(element.localName.toLowerCase())) return false;
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.localName.toLowerCase();
      if (name.startsWith("on")) return false;
      if ((name === "href" || name === "src") && !/^#[\w:.-]+$/.test(attribute.value)) return false;
    }
  }
  return true;
}
