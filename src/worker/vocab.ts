import vocab from '../../vocab/vocab.json'

export type FeelTerm = { term: string; means: string; synonyms: string[] }
export const VOCAB = vocab as {
  version: number
  about: string
  kinds: Record<string, string>
  sections: Record<string, string>
  sources: string[]
  feel: FeelTerm[]
}

export const FEEL_TERMS = VOCAB.feel.map((f) => f.term)
export const KINDS = Object.keys(VOCAB.kinds)
export const SECTIONS = Object.keys(VOCAB.sections)

const norm = (s: string) => s.toLowerCase().trim().replace(/[_\s]+/g, ' ')

/** word or phrase -> canonical feel term */
const synonymIndex = new Map<string, string>()
for (const f of VOCAB.feel) {
  synonymIndex.set(norm(f.term), f.term)
  synonymIndex.set(norm(f.term.replace(/-/g, ' ')), f.term)
  for (const s of f.synonyms) synonymIndex.set(norm(s), f.term)
}

/** Map a free word to a vocabulary feel term, if the contract knows it. */
export const canonicalFeel = (word: string): string | undefined => {
  const w = norm(word)
  return synonymIndex.get(w) ?? synonymIndex.get(w.replace(/-/g, ' ')) ?? synonymIndex.get(w.replace(/s$/, ''))
}

/** Expand a search query: every word or two-word phrase that names a feel adds its canonical term. */
export const expandQuery = (q: string): { words: string[]; feel: string[] } => {
  const words = q.toLowerCase().split(/[^\p{L}\p{N}&-]+/u).filter(Boolean)
  const feel = new Set<string>()
  for (let i = 0; i < words.length; i++) {
    const one = canonicalFeel(words[i]!)
    if (one) feel.add(one)
    if (i + 1 < words.length) {
      const two = canonicalFeel(`${words[i]} ${words[i + 1]}`)
      if (two) feel.add(two)
    }
  }
  return { words, feel: [...feel] }
}

/** A compact, model-readable version of the contract, used in prompts and MCP tool descriptions. */
export const contractText = () =>
  [
    `Blipse vocabulary v${VOCAB.version}.`,
    `kind (one of): ${KINDS.join(', ')}.`,
    `section (one of): ${SECTIONS.join(', ')}.`,
    `feel words (lowercase, prefer these): ${VOCAB.feel.map((f) => `${f.term} (${f.means})`).join('; ')}.`,
    `Synonyms are folded into these feel words at search time, e.g. "chunky serif" -> bold-type, "kawaii" -> cute, "moody" -> dark.`,
  ].join('\n')
