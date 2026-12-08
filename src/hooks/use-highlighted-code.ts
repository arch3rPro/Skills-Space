import { useEffect, useMemo, useState } from "react"
import type { loadHighlighter } from "@/lib/highlighter"

type Loaded = Awaited<ReturnType<typeof loadHighlighter>>
type Lines = ReturnType<NonNullable<Loaded>["highlight"]>["lines"]

const highlights = new Map<string, Lines>()
const maxEntries = 32
const maxCachedCodeLength = 16_384

export function useHighlightedCode(code: string, language: string) {
  const [loaded, setLoaded] = useState<{ language: string; highlighter: Loaded } | null>(null)
  useEffect(() => {
    let cancelled = false
    import("@/lib/highlighter").then(module => module.loadHighlighter(language)).then(highlighter => {
      if (!cancelled) setLoaded({ language, highlighter })
    }).catch(() => { /* Keep readable plain text if highlighting is unavailable. */ })
    return () => { cancelled = true }
  }, [language])

  const highlighter = loaded?.language === language ? loaded.highlighter : null
  return useMemo(() => {
    try {
      if (!highlighter) return code.split("\n")
      if (code.length > maxCachedCodeLength) return highlighter.highlight(code).lines
      const key = JSON.stringify([language, code])
      const cached = highlights.get(key)
      const lines = cached ?? highlighter.highlight(code).lines
      if (cached) highlights.delete(key)
      highlights.set(key, lines)
      if (highlights.size > maxEntries) {
        const oldest = highlights.keys().next()
        if (!oldest.done) highlights.delete(oldest.value)
      }
      return lines
    }
    catch { return code.split("\n") }
  }, [code, highlighter, language])
}
