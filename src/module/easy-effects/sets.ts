import { actorTokenDocument } from "../acting-user.js";
import { tokenDistanceSquares } from "../canvas/spatial.js";
import { tokenRelation } from "../factions.js";
import { actorIdentityKey, sameActor, selectRelativeActors } from "./burst-roles.js";

type SetActor = Actor.Implementation;
type SetToken = TokenDocument.Implementation;

export type SetBase = "enemies" | "allies" | "all";

export type SetFilter =
  | { kind: "within"; squares: number; of: SetActor }
  | { kind: "adjacent"; to: SetActor }
  | { kind: "except"; actor: SetActor };
  
export function selectSet(
  combat: Combat.Implementation,
  self: SetActor | null,
  base: SetBase,
  filters: SetFilter[] = [],
): SetActor[] {
  const actors: SetActor[] = [];
  const tokens = new Map<string, SetToken>();
  for (const combatant of combat.combatants) {
    const actor = combatant.actor;
    if (!actor) continue;
    actors.push(actor);
    const key = actorIdentityKey(actor);
    if (key && combatant.token && !tokens.has(key)) tokens.set(key, combatant.token);
  }
  const tokenOf = (actor: SetActor): SetToken | null => {
    const key = actorIdentityKey(actor);
    return (key ? tokens.get(key) : undefined) ?? actorTokenDocument(actor);
  };

  let picked: SetActor[] = selectRelativeActors(actors, self, base, (a: SetActor, b: SetActor) => tokenRelation(tokenOf(a), tokenOf(b))) ?? [];
  for (const filter of filters) picked = picked.filter((actor) => keeps(filter, actor, tokenOf));
  return picked;
}

function keeps(filter: SetFilter, actor: SetActor, tokenOf: (actor: SetActor) => SetToken | null): boolean {
  if (filter.kind === "except") return !sameActor(actor, filter.actor);
  const distance = squaresBetween(tokenOf(actor), tokenOf(filter.kind === "within" ? filter.of : filter.to));
  if (distance == null) return false;
  return filter.kind === "within" ? distance <= filter.squares : distance === 1;
}

function squaresBetween(a: SetToken | null, b: SetToken | null): number | null {
  if (!a || !b || a.parent !== b.parent) return null;
  return tokenDistanceSquares(a, b);
}
