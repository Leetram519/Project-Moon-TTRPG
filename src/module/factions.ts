import { actorTokenDocument } from "./acting-user.js";
import { tokenDocument } from "./shared-helpers.js";

const SYSTEM_ID = "projectmoonttrpg";

export const FACTIONS_SETTING = "factions";
export const FACTION_FLAG_PATH = `flags.${SYSTEM_ID}.faction`;

export type Faction = {
  id: string;
  name: string;
  disposition: CONST.TOKEN_DISPOSITIONS;
};

export type FactionRelation = {
  a: string;
  b: string;
  disposition: CONST.TOKEN_DISPOSITIONS;
};

// has to be a type
export type FactionConfig = {
  factions: Faction[];
  relations: FactionRelation[];
};

export type Relation = "ally" | "neutral" | "enemy";

type FactionToken = TokenDocument.Implementation | Token.Implementation | foundry.data.PrototypeToken | null | undefined;

export function getFactionConfig(): FactionConfig {
  const stored: Partial<FactionConfig> = game.settings.get(SYSTEM_ID, FACTIONS_SETTING) ?? {};
  return {
    factions: Array.isArray(stored.factions) ? stored.factions : [],
    relations: Array.isArray(stored.relations) ? stored.relations : [],
  };
}

export function tokenFactionId(token: FactionToken): string | null {
  const id = tokenDocument(token)?.flags?.[SYSTEM_ID]?.faction;
  return typeof id === "string" && id ? id : null;
}

export function tokenFactionName(token: FactionToken): string {
  const id = tokenFactionId(token);
  if (!id) return "";
  return getFactionConfig().factions.find((faction) => faction.id === id)?.name ?? "";
}

export function tokenDisposition(token: FactionToken): number | null {
  const raw = tokenDocument(token)?.disposition;
  if (raw == null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function factionRelation(config: FactionConfig, a: string, b: string): Relation {
  if (a === b) return "ally";
  const { FRIENDLY, NEUTRAL } = CONST.TOKEN_DISPOSITIONS;
  const row = config.relations.find((entry) => (entry.a === a && entry.b === b) || (entry.a === b && entry.b === a));
  if (row?.disposition === FRIENDLY) return "ally";
  if (row?.disposition === NEUTRAL) return "neutral";
  return "enemy";
}

export function tokenRelation(a: FactionToken, b: FactionToken): Relation | null {
  const factionA = tokenFactionId(a);
  const factionB = tokenFactionId(b);
  if (factionA && factionB) {
    const config = getFactionConfig();
    const known = (id: string) => config.factions.some((faction) => faction.id === id);
    if (known(factionA) && known(factionB)) return factionRelation(config, factionA, factionB);
  }
  const dispositionA = tokenDisposition(a);
  const dispositionB = tokenDisposition(b);
  if (dispositionA == null || dispositionB == null) return null;
  const { NEUTRAL } = CONST.TOKEN_DISPOSITIONS;
  if (dispositionA === NEUTRAL || dispositionB === NEUTRAL) return "neutral";
  return dispositionA === dispositionB ? "ally" : "enemy";
}

export function actorRelation(a: Actor.Implementation | null | undefined, b: Actor.Implementation | null | undefined): Relation | null {
  return tokenRelation(actorTokenDocument(a), actorTokenDocument(b));
}
