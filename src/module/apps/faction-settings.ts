import { pmWindowClasses } from "./dialog-classes.js";
import { ReactiveDialog } from "./reactive-dialog.js";
import { FACTION_FLAG_PATH, FACTIONS_SETTING, getFactionConfig, tokenFactionId } from "../factions.js";
import type { Faction, FactionConfig, FactionRelation } from "../factions.js";
import type { DeepPartial } from "fvtt-types/utils";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const { FormDataExtended } = foundry.applications.ux;

const SYSTEM_ID = "projectmoonttrpg";

type Disposition = CONST.TOKEN_DISPOSITIONS;

type RawEntries<Entry> = Record<string, { [Key in keyof Entry]?: unknown } | null | undefined> | ({ [Key in keyof Entry]?: unknown } | null | undefined)[];

interface RawFactionConfig {
  factions?: RawEntries<Faction>;
  relations?: RawEntries<FactionRelation>;
}

type FormValues<Entry> = { [Key in keyof Entry]: Entry[Key] | string };

type FactionHolder = TokenDocument.Implementation | foundry.data.PrototypeToken;

interface FactionDraft {
  factions: FormValues<Faction>[];
  relations: FormValues<FactionRelation>[];
}

function dispositionChoices() {
  const { FRIENDLY, NEUTRAL, HOSTILE, SECRET } = CONST.TOKEN_DISPOSITIONS;
  return [
    { value: FRIENDLY, label: "TOKEN.DISPOSITION.FRIENDLY" },
    { value: NEUTRAL, label: "TOKEN.DISPOSITION.NEUTRAL" },
    { value: HOSTILE, label: "TOKEN.DISPOSITION.HOSTILE" },
    { value: SECRET, label: "TOKEN.DISPOSITION.SECRET" },
  ];
}

/** Drops nameless factions and relations that point at a missing faction. Relations can be Friendly, Neutral or Hostile (Hostile is also what a missing relation means). */
function normalizeFactionConfig(raw: RawFactionConfig = {}): FactionConfig {
  const { FRIENDLY, NEUTRAL, HOSTILE } = CONST.TOKEN_DISPOSITIONS;
  const dispositions = new Set<number>(Object.values(CONST.TOKEN_DISPOSITIONS));
  const factions: Faction[] = [];
  for (const entry of Object.values(raw.factions ?? {})) {
    const id = String(entry?.id ?? "").trim();
    const name = String(entry?.name ?? "").trim();
    if (!id || !name || factions.some((faction) => faction.id === id)) continue;
    const disposition = Number(entry?.disposition);
    factions.push({ id, name, disposition: dispositions.has(disposition) ? disposition as Disposition : HOSTILE });
  }
  const known = new Set(factions.map((faction) => faction.id));
  const relations = new Map<string, FactionRelation>();
  for (const entry of Object.values(raw.relations ?? {})) {
    const a = String(entry?.a ?? "");
    const b = String(entry?.b ?? "");
    const disposition = Number(entry?.disposition);
    if (a === b || !known.has(a) || !known.has(b)) continue;
    if (disposition !== FRIENDLY && disposition !== NEUTRAL && disposition !== HOSTILE) continue;
    relations.set([a, b].sort().join("|"), { a, b, disposition: disposition as Disposition });
  }
  return { factions, relations: [...relations.values()] };
}

async function syncFactionDispositions(before: FactionConfig, next: FactionConfig): Promise<void> {
  const changed = new Map<string, Disposition>();
  for (const faction of next.factions) {
    const old = before.factions.find((entry) => entry.id === faction.id);
    if (old && old.disposition !== faction.disposition) changed.set(faction.id, faction.disposition);
  }
  if (!changed.size) return;
  const wanted = (token: FactionHolder) => changed.get(tokenFactionId(token) ?? "");
  const outdated = (token: FactionHolder) => {
    const disposition = wanted(token);
    return disposition != null && token.disposition !== disposition;
  };
  for (const scene of game.scenes) {
    const updates = scene.tokens.filter(outdated)
      .map((token) => ({ _id: token.id, disposition: wanted(token) }));
    if (updates.length) await scene.updateEmbeddedDocuments("Token", updates);
  }
  const actorUpdates = game.actors.filter((actor) => outdated(actor.prototypeToken))
    .map((actor) => ({ _id: actor.id, prototypeToken: { disposition: wanted(actor.prototypeToken) } }));
  if (actorUpdates.length) await Actor.updateDocuments(actorUpdates);
}

class FactionSettings extends HandlebarsApplicationMixin(ApplicationV2) {
  static override DEFAULT_OPTIONS = {
    id: "pmttrpg-faction-settings",
    classes: pmWindowClasses("pm-factions"),
    tag: "form",
    position: { width: 540 },
    window: {
      title: "PMTTRPG.Factions.Title",
      icon: "fa-solid fa-flag",
      resizable: true,
    },
    form: {
      handler: FactionSettings.#onSubmit,
      closeOnSubmit: true,
    },
    actions: {
      addFaction: FactionSettings.#onAddFaction,
      removeFaction: FactionSettings.#onRemoveFaction,
      addRelation: FactionSettings.#onAddRelation,
      removeRelation: FactionSettings.#onRemoveRelation,
      cancel: FactionSettings.#onCancel,
    },
  };

  static override PARTS = {
    main: {
      template: "systems/projectmoonttrpg/templates/apps/faction-settings.hbs",
      templates: [ReactiveDialog.FOOTER],
      root: true,
    },
  };

  #draft: FactionDraft = foundry.utils.deepClone(getFactionConfig());

  protected override async _prepareContext(options: DeepPartial<foundry.applications.api.ApplicationV2.RenderOptions> & { isFirstRender: boolean }) {
    const context = await super._prepareContext(options);
    const unnamed = game.i18n.localize("PMTTRPG.Factions.Unnamed");
    const dispositions = dispositionChoices();
    return Object.assign(context, {
      factions: this.#draft.factions,
      relations: this.#draft.relations,
      dispositions,
      relationChoices: dispositions.slice(0, 3),
      factionChoices: this.#draft.factions.map((faction) => ({ value: faction.id, label: faction.name || unnamed })),
      canAddRelation: this.#draft.factions.length > 1,
      confirm: { labelKey: "PMTTRPG.Factions.Save" },
    });
  }

  protected override _onChangeForm(formConfig: foundry.applications.api.ApplicationV2.FormConfiguration, event: Event) {
    super._onChangeForm(formConfig, event);
    const input = event.target as HTMLInputElement | null;
    const id = input?.dataset?.factionId;
    if (!input || !id) return;
    const label = input.value.trim() || game.i18n.localize("PMTTRPG.Factions.Unnamed");
    for (const option of this.element.querySelectorAll(`.pm-factions__relation option[value="${CSS.escape(id)}"]`)) {
      option.textContent = label;
    }
  }

  #readForm(): FactionDraft {
    const data = foundry.utils.expandObject(new FormDataExtended(this.form!).object) as {
      factions?: Record<string, FormValues<Faction>>;
      relations?: Record<string, FormValues<FactionRelation>>;
    };
    return {
      factions: Object.values(data.factions ?? {}),
      relations: Object.values(data.relations ?? {}),
    };
  }

  static #onAddFaction(this: FactionSettings) {
    this.#draft = this.#readForm();
    this.#draft.factions.push({ id: foundry.utils.randomID(), name: "", disposition: CONST.TOKEN_DISPOSITIONS.HOSTILE });
    this.render();
  }

  static #onRemoveFaction(this: FactionSettings, _event: PointerEvent, target: HTMLElement) {
    this.#draft = this.#readForm();
    const [removed] = this.#draft.factions.splice(Number(target.dataset.index), 1);
    this.#draft.relations = this.#draft.relations.filter((relation) => relation.a !== removed?.id && relation.b !== removed?.id);
    this.render();
  }

  static #onAddRelation(this: FactionSettings) {
    this.#draft = this.#readForm();
    const [first, second] = this.#draft.factions;
    if (!second) return;
    this.#draft.relations.push({ a: first.id, b: second.id, disposition: CONST.TOKEN_DISPOSITIONS.FRIENDLY });
    this.render();
  }

  static #onRemoveRelation(this: FactionSettings, _event: PointerEvent, target: HTMLElement) {
    this.#draft = this.#readForm();
    this.#draft.relations.splice(Number(target.dataset.index), 1);
    this.render();
  }

  static async #onCancel(this: FactionSettings): Promise<void> {
    await this.close();
  }

  static async #onSubmit(_event: Event, _form: HTMLFormElement, formData: foundry.applications.ux.FormDataExtended) {
    const before = getFactionConfig();
    const next = normalizeFactionConfig(foundry.utils.expandObject(formData.object) as RawFactionConfig);
    await game.settings.set(SYSTEM_ID, FACTIONS_SETTING, next);
    await syncFactionDispositions(before, next);
  }
}

function addTokenFactionField(app: { id: string; token: FactionHolder }, element: HTMLElement): void {
  const disposition = element.querySelector<HTMLSelectElement>('select[name="disposition"]');
  const group = disposition?.closest(".form-group");
  if (!disposition || !group || element.querySelector(`[name="${FACTION_FLAG_PATH}"]`)) return;
  const { factions } = getFactionConfig();
  const select = foundry.applications.fields.createSelectInput({
    name: FACTION_FLAG_PATH,
    value: tokenFactionId(app.token) ?? "",
    blank: game.i18n.localize("PMTTRPG.Factions.None"),
    options: factions.map((faction) => ({ value: faction.id, label: faction.name })),
  });
  select.addEventListener("change", () => {
    const faction = factions.find((entry) => entry.id === select.value);
    if (!faction) return;
    disposition.value = String(faction.disposition);
    disposition.dispatchEvent(new Event("change", { bubbles: true }));
  });
  group.after(foundry.applications.fields.createFormGroup({
    label: "PMTTRPG.Factions.Field",
    localize: true,
    input: select,
    rootId: app.id,
  }));
}

export function registerFactions(): void {
  game.settings.register(SYSTEM_ID, FACTIONS_SETTING, {
    name: "PMTTRPG.Settings.factions.name",
    scope: "world",
    config: false,
    type: Object,
    default: { factions: [], relations: [] },
  });
  game.settings.registerMenu(SYSTEM_ID, "factionsMenu", {
    name: "PMTTRPG.Settings.factions.name",
    hint: "PMTTRPG.Settings.factions.hint",
    label: "PMTTRPG.Settings.factions.label",
    icon: "fa-solid fa-flag",
    type: FactionSettings,
    restricted: true,
  });
  Hooks.on("renderTokenApplication", addTokenFactionField);
}
