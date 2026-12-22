/**
 * Which Solidtime project a Paseo project (a repo) most likely belongs to, by name.
 *
 * Repo names and project names rarely match exactly ("scoreboard.app" vs "Scoreboard", "acme-web"
 * vs "Acme website"), so both are reduced to words and compared. The repo default the person set
 * always wins over this; this is only the first guess for a repo nobody has mapped yet.
 */

export interface Candidate {
  id: string;
  name: string;
  clientName: string | null;
}

const NOISE = new Set([
  "the", "and", "de", "la", "le", "les", "des", "app", "www", "web", "site", "repo", "git",
  "ai", "io", "com", "fr", "net", "org", "dev", "v2", "v3", "new", "old",
]);

export function words(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !NOISE.has(w));
}

/** Score in [0, 1]: share of the repo's words found in the project's name (or its client's). */
export function score(repoName: string, candidate: Candidate): number {
  const repo = words(repoName);
  if (repo.length === 0) return 0;
  const projectWords = words(candidate.name);
  const target = new Set([...projectWords, ...words(candidate.clientName ?? "")]);
  const squashedRepo = repo.join("");
  const squashedProject = projectWords.join("");
  if (squashedRepo && squashedRepo === squashedProject) return 1;
  let hits = 0;
  for (const w of repo) {
    if (target.has(w)) hits += 1;
    else if ([...target].some((t) => t.length >= 4 && w.length >= 4 && (t.startsWith(w) || w.startsWith(t)))) {
      hits += 0.6;
    }
  }
  return hits / repo.length;
}

export function bestMatch(repoName: string, candidates: readonly Candidate[]): Candidate | null {
  let best: Candidate | null = null;
  let bestScore = 0;
  let tie = false;
  for (const c of candidates) {
    const s = score(repoName, c);
    if (s > bestScore) {
      best = c;
      bestScore = s;
      tie = false;
    } else if (s === bestScore && s > 0) {
      tie = true;
    }
  }
  // A weak or ambiguous guess is worse than asking.
  if (bestScore < 0.6 || tie) return null;
  return best;
}
