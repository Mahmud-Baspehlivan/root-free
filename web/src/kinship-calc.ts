// Shortest-path kinship calculator (Turkish & English, no DOM imports).
// Answers: "How is `toId` related to `fromId`?" ("toId, fromId'nin nesi?")

import type { Gender, Person, Tree } from "./types.ts";

export type StepKind = "up" | "down" | "sibling" | "partner";
export type KinshipLang = "tr" | "en";

export interface KinshipStep {
  from: string;
  to: string;
  kind: StepKind;
}

export interface KinshipResult {
  /** Ordered person ids from fromId to toId (inclusive). */
  path: string[];
  /** Directed hops connecting consecutive ids in `path`. */
  steps: KinshipStep[];
  /** Human-readable relationship label for `toId` relative to `fromId`. */
  label: string;
}

interface Edge {
  to: string;
  kind: StepKind;
}

const EDGE_ORDER: Record<StepKind, number> = { up: 0, down: 1, sibling: 2, partner: 3 };

/** Find the shortest relationship path from `fromId` to `toId` and name it. */
export function findKinship(
  tree: Pick<Tree, "people" | "relationships">,
  fromId: string,
  toId: string,
  lang: KinshipLang = "tr",
): KinshipResult | null {
  if (!tree.people[fromId] || !tree.people[toId]) return null;
  if (fromId === toId) {
    return { path: [fromId], steps: [], label: lang === "tr" ? "Kendisi" : "Self" };
  }

  const adj = buildGraph(tree);
  const prev = new Map<string, KinshipStep>();
  const visited = new Set<string>([fromId]);
  const queue: string[] = [fromId];

  let found = false;
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    for (const edge of adj.get(cur) ?? []) {
      if (visited.has(edge.to)) continue;
      visited.add(edge.to);
      prev.set(edge.to, { from: cur, to: edge.to, kind: edge.kind });
      if (edge.to === toId) {
        found = true;
        break;
      }
      queue.push(edge.to);
    }
    if (found) break;
  }

  if (!found) return null;

  const steps: KinshipStep[] = [];
  const path: string[] = [toId];
  let cur = toId;
  while (cur !== fromId) {
    const step = prev.get(cur)!;
    steps.push(step);
    path.push(step.from);
    cur = step.from;
  }
  steps.reverse();
  path.reverse();

  return {
    path,
    steps,
    label: describeKinship(tree.people, path, steps, lang),
  };
}

/** Human label for a single hop in the step-by-step trail. */
export function stepWord(kind: StepKind, targetGender: Gender | undefined, lang: KinshipLang): string {
  const g = targetGender ?? "unknown";
  if (lang === "tr") {
    if (kind === "up") return g === "male" ? "babası" : g === "female" ? "annesi" : "ebeveyni";
    if (kind === "down") return g === "male" ? "oğlu" : g === "female" ? "kızı" : "çocuğu";
    if (kind === "partner") return "eşi";
    return g === "male" ? "erkek kardeşi" : g === "female" ? "kız kardeşi" : "kardeşi";
  }
  if (kind === "up") return g === "male" ? "father" : g === "female" ? "mother" : "parent";
  if (kind === "down") return g === "male" ? "son" : g === "female" ? "daughter" : "child";
  if (kind === "partner") return "spouse";
  return g === "male" ? "brother" : g === "female" ? "sister" : "sibling";
}

function buildGraph(tree: Pick<Tree, "people" | "relationships">): Map<string, Edge[]> {
  const adj = new Map<string, Edge[]>();
  const seen = new Set<string>();
  const add = (from: string, to: string, kind: StepKind) => {
    if (from === to || !tree.people[from] || !tree.people[to]) return;
    const key = `${from}|${to}|${kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    const list = adj.get(from) ?? [];
    list.push({ to, kind });
    adj.set(from, list);
  };

  for (const r of tree.relationships) {
    if (r.type === "parent") {
      add(r.a, r.b, "down");
      add(r.b, r.a, "up");
    } else if (r.type === "child") {
      add(r.a, r.b, "up");
      add(r.b, r.a, "down");
    } else if (r.type === "partner") {
      add(r.a, r.b, "partner");
      add(r.b, r.a, "partner");
    } else if (r.type === "sibling") {
      add(r.a, r.b, "sibling");
      add(r.b, r.a, "sibling");
    }
  }

  for (const list of adj.values()) {
    list.sort((a, b) => EDGE_ORDER[a.kind] - EDGE_ORDER[b.kind]);
  }
  return adj;
}

function describeKinship(
  people: Record<string, Person>,
  path: string[],
  steps: KinshipStep[],
  lang: KinshipLang,
): string {
  const target = people[path[path.length - 1]];
  const tg: Gender = target?.gender ?? "unknown";

  // 1. Pure blood paths: u ups, optional single sibling step, then d downs.
  const blood = parseBloodPath(steps);
  if (blood) {
    const firstParentGender: Gender = steps[0]?.kind === "up" ? (people[path[1]]?.gender ?? "unknown") : "unknown";
    return describeBlood(blood.up, blood.down, tg, firstParentGender, lang);
  }

  // 2. Marriage / in-law paths: collapse [up, down] into a virtual sibling hop.
  const norm = collapseSiblings(steps);
  const pattern = norm.map((s) => s.kind).join(",");
  const inLaw = describeInLaw(pattern, people, norm, tg, lang);
  if (inLaw) return inLaw;

  return lang === "tr" ? `${steps.length} adım uzaklıkta akraba` : `Related (${steps.length} steps)`;
}

function parseBloodPath(steps: KinshipStep[]): { up: number; down: number } | null {
  let up = 0;
  let down = 0;
  let phase: "up" | "down" = "up";
  let sawSibling = false;
  for (const s of steps) {
    if (s.kind === "partner") return null;
    if (s.kind === "up") {
      if (phase !== "up") return null;
      up++;
    } else if (s.kind === "sibling") {
      if (sawSibling || phase !== "up") return null;
      sawSibling = true;
      phase = "down";
    } else {
      phase = "down";
      down++;
    }
  }
  return sawSibling ? { up: up + 1, down: down + 1 } : { up, down };
}

function describeBlood(
  u: number,
  d: number,
  tg: Gender,
  firstParentGender: Gender,
  lang: KinshipLang,
): string {
  if (lang === "tr") {
    if (u === 1 && d === 0) return tg === "male" ? "Baba" : tg === "female" ? "Anne" : "Ebeveyn";
    if (u === 2 && d === 0) {
      if (tg === "male") return "Dede";
      if (tg === "female") {
        return firstParentGender === "male" ? "Babaanne" : firstParentGender === "female" ? "Anneanne" : "Nine";
      }
      return "Büyükbaba / Büyükanne";
    }
    if (u === 3 && d === 0) return tg === "male" ? "Büyük dede" : tg === "female" ? "Büyük nine" : "Büyük ebeveyn";
    if (u >= 4 && d === 0) {
      const n = u - 2;
      return tg === "male" ? `${n}. büyük dede` : tg === "female" ? `${n}. büyük nine` : `${n}. büyük ebeveyn`;
    }
    if (u === 0 && d === 1) return tg === "male" ? "Oğul" : tg === "female" ? "Kız" : "Çocuk";
    if (u === 0 && d === 2) return "Torun";
    if (u === 0 && d === 3) return "Torun çocuğu";
    if (u === 0 && d >= 4) return `${d - 1}. kuşak torun`;
    if (u === 1 && d === 1) return tg === "male" ? "Erkek kardeş" : tg === "female" ? "Kız kardeş" : "Kardeş";
    if (u === 2 && d === 1) {
      if (firstParentGender === "male") return tg === "male" ? "Amca" : tg === "female" ? "Hala" : "Amca / Hala";
      if (firstParentGender === "female") return tg === "male" ? "Dayı" : tg === "female" ? "Teyze" : "Dayı / Teyze";
      return tg === "male" ? "Amca / Dayı" : tg === "female" ? "Hala / Teyze" : "Amca / Dayı / Hala / Teyze";
    }
    if (u === 3 && d === 1) {
      if (firstParentGender === "male") {
        return tg === "male" ? "Büyük amca" : tg === "female" ? "Büyük hala" : "Büyük amca / hala";
      }
      if (firstParentGender === "female") {
        return tg === "male" ? "Büyük dayı" : tg === "female" ? "Büyük teyze" : "Büyük dayı / teyze";
      }
      return tg === "male" ? "Büyük amca / dayı" : tg === "female" ? "Büyük hala / teyze" : "Büyük amca / teyze";
    }
    if (u === 1 && d === 2) return "Yeğen";
    if (u === 1 && d === 3) return "Yeğen çocuğu";
    if (u === 2 && d === 2) return "Kuzen";
    if (u === 3 && d === 2) return "Anne/baba kuzeni";
    if (u === 2 && d === 3) return "Kuzen çocuğu";
    if (u === 3 && d === 3) return "İkinci kuzen";
    if (u >= 2 && d >= 2) {
      const degree = Math.min(u, d) - 1;
      const diff = Math.abs(u - d);
      return diff === 0 ? `${degree}. kuzen` : `${degree}. kuzen (${diff} kuşak fark)`;
    }
    if (u > 3 && d === 1) return `${u - 2}. büyük amca / teyze`;
    return `${u + d} adım kan bağı`;
  }

  // English
  if (u === 1 && d === 0) return tg === "male" ? "Father" : tg === "female" ? "Mother" : "Parent";
  if (u === 2 && d === 0) return tg === "male" ? "Grandfather" : tg === "female" ? "Grandmother" : "Grandparent";
  if (u === 3 && d === 0) {
    return tg === "male" ? "Great-grandfather" : tg === "female" ? "Great-grandmother" : "Great-grandparent";
  }
  if (u >= 4 && d === 0) {
    const n = u - 2;
    return tg === "male" ? `${n}x great-grandfather` : tg === "female" ? `${n}x great-grandmother` : `${n}x great-grandparent`;
  }
  if (u === 0 && d === 1) return tg === "male" ? "Son" : tg === "female" ? "Daughter" : "Child";
  if (u === 0 && d === 2) return tg === "male" ? "Grandson" : tg === "female" ? "Granddaughter" : "Grandchild";
  if (u === 0 && d === 3) return "Great-grandchild";
  if (u === 0 && d >= 4) return `${d - 2}x great-grandchild`;
  if (u === 1 && d === 1) return tg === "male" ? "Brother" : tg === "female" ? "Sister" : "Sibling";
  if (u === 2 && d === 1) return tg === "male" ? "Uncle" : tg === "female" ? "Aunt" : "Uncle / Aunt";
  if (u === 3 && d === 1) return tg === "male" ? "Great-uncle" : tg === "female" ? "Great-aunt" : "Great-uncle / aunt";
  if (u === 1 && d === 2) return tg === "male" ? "Nephew" : tg === "female" ? "Niece" : "Nephew / Niece";
  if (u === 1 && d === 3) return tg === "male" ? "Grandnephew" : tg === "female" ? "Grandniece" : "Grandnephew / niece";
  if (u === 2 && d === 2) return "Cousin";
  if (u >= 2 && d >= 2) {
    const degree = Math.min(u, d) - 1;
    const diff = Math.abs(u - d);
    const ord = degree === 1 ? "First" : degree === 2 ? "Second" : degree === 3 ? "Third" : `${degree}th`;
    if (diff === 0) return `${ord} cousin`;
    const rem = diff === 1 ? "once" : diff === 2 ? "twice" : `${diff}x`;
    return `${ord} cousin ${rem} removed`;
  }
  if (u > 3 && d === 1) return `${u - 2}x great-uncle / aunt`;
  return `Blood relative (${u + d} steps)`;
}

function collapseSiblings(steps: KinshipStep[]): KinshipStep[] {
  const out: KinshipStep[] = [];
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].kind === "up" && steps[i + 1]?.kind === "down") {
      out.push({ from: steps[i].from, to: steps[i + 1].to, kind: "sibling" });
      i++;
    } else {
      out.push(steps[i]);
    }
  }
  return out;
}

function describeInLaw(
  pattern: string,
  people: Record<string, Person>,
  norm: KinshipStep[],
  tg: Gender,
  lang: KinshipLang,
): string | null {
  const spouseGender: Gender = norm[0]?.kind === "partner" ? (people[norm[0].to]?.gender ?? "unknown") : "unknown";

  if (lang === "tr") {
    switch (pattern) {
      case "partner":
        return "Eş";
      case "partner,up":
        return tg === "male" ? "Kayınpeder" : tg === "female" ? "Kayınvalide" : "Kayın ebeveyn";
      case "down,partner":
        return tg === "male" ? "Damat" : tg === "female" ? "Gelin" : "Çocuğun eşi";
      case "sibling,partner":
        return tg === "male" ? "Enişte" : tg === "female" ? "Yenge" : "Kardeş eşi";
      case "partner,sibling":
        if (tg === "male") return "Kayınbirader";
        if (tg === "female") {
          if (spouseGender === "female") return "Baldız";
          if (spouseGender === "male") return "Görümce";
          return "Baldız / Görümce";
        }
        return "Eşin kardeşi";
      case "partner,sibling,partner":
        if (spouseGender === "male" && tg === "female") return "Elti";
        if (spouseGender === "female" && tg === "male") return "Bacanak";
        return "Bacanak / Elti";
      case "up,sibling,partner":
        return tg === "male" ? "Enişte" : tg === "female" ? "Yenge" : "Enişte / Yenge";
      case "down,partner,up":
        return "Dünür";
      case "up,partner":
        return tg === "male" ? "Üvey baba" : tg === "female" ? "Üvey anne" : "Üvey ebeveyn";
      case "partner,down":
        return tg === "male" ? "Üvey oğul" : tg === "female" ? "Üvey kız" : "Üvey çocuk";
      case "partner,down,down":
        return "Üvey torun";
      case "up,up,partner":
        return tg === "male" ? "Üvey dede" : tg === "female" ? "Üvey nine" : "Üvey büyükbaba / büyükanne";
      case "partner,sibling,down":
        return "Eşin yeğeni";
      case "down,down,partner":
        return "Torun eşi";
      default:
        return null;
    }
  }

  // English
  switch (pattern) {
    case "partner":
      return "Spouse";
    case "partner,up":
      return tg === "male" ? "Father-in-law" : tg === "female" ? "Mother-in-law" : "Parent-in-law";
    case "down,partner":
      return tg === "male" ? "Son-in-law" : tg === "female" ? "Daughter-in-law" : "Child-in-law";
    case "sibling,partner":
    case "partner,sibling":
      return tg === "male" ? "Brother-in-law" : tg === "female" ? "Sister-in-law" : "Sibling-in-law";
    case "partner,sibling,partner":
      return "Co-sibling-in-law";
    case "up,sibling,partner":
      return tg === "male" ? "Uncle by marriage" : tg === "female" ? "Aunt by marriage" : "Aunt / uncle by marriage";
    case "down,partner,up":
      return "Co-parent-in-law";
    case "up,partner":
      return tg === "male" ? "Stepfather" : tg === "female" ? "Stepmother" : "Stepparent";
    case "partner,down":
      return tg === "male" ? "Stepson" : tg === "female" ? "Stepdaughter" : "Stepchild";
    case "partner,down,down":
      return "Step-grandchild";
    case "up,up,partner":
      return tg === "male" ? "Step-grandfather" : tg === "female" ? "Step-grandmother" : "Step-grandparent";
    case "partner,sibling,down":
      return tg === "male" ? "Nephew by marriage" : tg === "female" ? "Niece by marriage" : "Nibling by marriage";
    case "down,down,partner":
      return "Grandchild's spouse";
    default:
      return null;
  }
}
