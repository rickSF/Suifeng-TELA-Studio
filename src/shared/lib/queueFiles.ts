// Shared by the queue and deletion paths. Never retain credentials or whole projects here.
const files = new Set<string>()
const normalize = (p: string) => p.replaceAll('\\', '/')
function visit(item: unknown) {
  if (typeof item === 'string') {
    const path = normalize(item)
    if (/^(outputs|projects)\//.test(path)) files.add(path)
  } else if (item && typeof item === 'object') {
    Object.values(item).forEach(visit)
  }
}
export const queueFiles = {
  track(items: unknown[]) { files.clear(); visit(items) },
  uses(path?: string | null) { return !!path && files.has(normalize(path)) }
}
