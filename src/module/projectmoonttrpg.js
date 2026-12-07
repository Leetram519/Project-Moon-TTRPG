import { PMTTRPG } from "./config.js";
import { ActorPMTTRPG } from "./actor/actor.js";
import { ItemPMTTRPG } from "./item/item.js";
import { TokenPMTTRPG } from "./canvas/token.js";
import { registerTokenDocumentPMTTRPG } from "./canvas/token-document.js";
import { registerTokenHUDPMTTRPG } from "./canvas/token-hud.js";
import { TokenRulerPMTTRPG } from "./canvas/token-ruler.js";
import { PMTTRPGItemSheet } from "./item/item-sheet.js";
import { PMTTRPGWeaponItemSheet } from "./item/weapon-item-sheet.js";
import { PMTTRPGSkillItemSheet } from "./item/skill-item-sheet.js";
import { PMTTRPGOutfitItemSheet } from "./item/outfit-item-sheet.js";
import { PMTTRPGAmmunitionItemSheet } from "./item/ammunition-item-sheet.js";
import { PMTTRPGToolItemSheet } from "./item/tool-item-sheet.js";
import { PMTTRPGEffectItemSheet } from "./item/effect-item-sheet.js";
import { PMTTRPGAugmentItemSheet } from "./item/augment-item-sheet.js";
import { PMTTRPGActorNpcSheet } from "./actor/actor-npc-sheet.js";
import { PMTTRPGCharacterSheet, registerSheetCombatRefresh } from "./actor/character-sheet.js";
import { PMTTRPGRegisterHelpers } from "./handlebars.js";
import { preloadHandlebarsTemplates } from "./templates.js";
import { PMTTRPGUtility } from "./utility.js";
import { PMTTRPGTargetingAPI } from "./targeting.js";
import { CombatSidebarPMTTRPG } from "./combat/combat.js";
import { registerCombatMovement } from "./combat/movement.js";
import { PMTTRPGStatusMacroAPI } from "./status-macro-api.js";
import { isAlwaysActiveParticipant, registerEasyEffectsHooks } from "./easy-effects/registry.js";
import {
  getRuleSubject,
  listRuleContributionProviders,
  registerRuleContributionProvider,
  resolveRuleProfile,
  unregisterRuleContributionProvider,
  registerOwnedContentRuleProvider,
} from "./rules/rule-contributions.js";
import { registerPlannedMovement } from "./movement/movement-commit.js";
import {
  FORCED_MOVEMENT_ACTION,
  MOVEMENT_NATURES,
  getPendingMovement,
  pendingMovementView,
} from "./movement/movement-plan.js";
import {
  listMovementProcessors,
  registerMovementProcessor,
  unregisterMovementProcessor,
} from "./movement/movement-processors.js";
import { markMovementActionProcessed, wasMovementActionProcessed } from "./movement/movement-actions.js";
import { pickCanvasPoint } from "./canvas/point-picker.js";
import { registerGrapple, registerGrapplePresentation } from "./grapple/grapple.js";
import {
  findRelationshipForTarget,
  isGrappleImmune,
  listGrappleRelationships,
} from "./grapple/grapple-state.js";
import { getGrappleRestrictions } from "./grapple/grapple-restrictions.js";
import { registerActorScriptHooks } from "./easy-effects/actor-scripts.js";
import { registerChoiceDialogSocket } from "./easy-effects/choice-dialog.js";
import { registerGmRouteSocket } from "./easy-effects/gm-route.js";
import { registerStatusTray, registerStatusTraySettings } from "./apps/status-tray.js";
import { registerWorldEasyEffectsSettings } from "./apps/easy-effects-editor.js";
import { registerFactions } from "./apps/faction-settings.js";
import { eeFlagsAPI } from "./apps/ee-flag-inspector.js";
import { buildEasyEffectsFromHostEffects, isEasyEffectsSyncDirty, splitManagedRegion, syncEasyEffectsFromHostEffects } from "./easy-effects/sync-from-effects.js";
import { getActorWeaponDamageType, isSelectableDamageType } from "./damage-application.js";
import { actorFromSpeaker } from "./acting-user.js";
import {
  registerTokenActionStateBadges,
  registerTokenStatusBadges,
  registerTokenStatusBadgeSettings,
} from "./canvas/token.js";
import { registerFallingSetting } from "./falling/fall-descent.js";
import { registerDisengagePresentation } from "./action-economy/disengage.js";
import { registerAssistPresentation } from "./action-economy/assist.js";
import { registerProtect } from "./action-economy/protect.js";
import { registerCoverPresentation } from "./action-economy/cover.js";
import { registerReadyPresentation } from "./action-economy/ready.js";
import { registerDelayIntent } from "./action-economy/delay.js";
import {
  registerClashChatListeners,
  applyChatUpdate,
  isChatUpdatePayload,
} from "./combat/clash-chat.js";
import { analyzeOpportunityMovement } from "./combat/opportunity/opportunity-movement.js";
import { normalizeFoundryOpportunityPath } from "./combat/opportunity/opportunity-path.js";
import {
  finalizeOpportunityAttackFromClash,
  resolveOpportunityAttackDecision,
} from "./combat/opportunity/opportunity-attack.js";
import {
  advanceCheckpoint,
  cancelOpportunitySession,
  completeOpportunitySession,
  createOpportunitySession,
  createOpportunitySessionFromCheckpoints,
  bindOpportunitySessionMovementId,
  createOpportunitySessionFromMovement,
  decideOpportunityAttack,
  decideOpportunityPass,
  expireOpportunitySession,
  forcePassPendingOpportunities,
  getAwaitingAttackDecisions,
  getCurrentCheckpoint,
  getOpportunityDecision,
  getOpportunitySession,
  markOpportunityAttackResolved,
  waitForOpportunityCheckpointResolution,
} from "./combat/opportunity/opportunity-session.js";
import {
  handleOpportunityDecision,
  handleOpportunityForcePass,
  presentOpportunitySession,
  registerOpportunityPromptListeners,
} from "./combat/opportunity/opportunity-prompt.js";
import { hasOpportunityTokenLock, registerOpportunityOrchestrator } from "./combat/opportunity/opportunity-orchestrator.js";
import {
  isAdministrativeMovementActive,
  registerOpportunityClientControls,
  setAdministrativeMovementHeld,
} from "./combat/opportunity/opportunity-preferences.js";
import { PMTTRPGClashAPI } from "./combat/clashing.js";
import { MigrationList, MigrationRunner } from "./migration/index.js";
import { HomebrewSettings } from "./settings/homebrew-settings.js";
//import { BoiHomebrew } from "./homebrew/boi-homebrew.js";
import { HomebrewRegistry } from "./homebrew/homebrew-registry.js";
import {
  applyDeclaredActorUpdate,
  applyDeclaredOwnedItemUpdate,
  declareActorAction,
  listActionDeclarationProcessors,
  registerActionDeclarationProcessor,
  unregisterActionDeclarationProcessor,
  registerDeclarationOnActionEmit,
} from "./action-economy/declare.js";
import {
  ACTION_DEFINITIONS,
  ACTION_GROUPS,
} from "./action-economy/catalog.js";
import {
  ACTION_KINDS,
  ECONOMY_TYPES,
} from "./action-economy/kinds.js";
import {
  declareManualEconomy,
  getEligibleAttackWeapons,
  openActionMenu,
} from "./action-economy/action-menu.js";
import {
  collectProvidedActions,
  executeCustomAction,
  listActionMenuCategories,
  listActionProviders,
  registerActionMenuCategory,
  registerActionProvider,
  registerCustomActionExecutor,
  unregisterActionMenuCategory,
  unregisterActionProvider,
  unregisterCustomActionExecutor,
} from "./action-economy/custom-actions.js";
import {
  bindSourceSlot,
  findBindingForTarget,
  listAvailableBindingSlots,
  listSourceBindings,
  unbindSourceSlot,
} from "./action-economy/action-bindings.js";
import { registerReactionUseCounter } from "./action-economy/reaction-use.js";
import {
  registerActionFeedback,
  registerActionFeedbackFloatingText,
  registerActionFeedbackSettings,
} from "./action-economy/action-feedback.js";
import { getEligibleOutfits } from "./action-economy/change-outfit.js";
import { getEligibleUseTools } from "./action-economy/use-tool.js";

import * as chat from "./chat.js";
import { registerDiceSoNice } from "./integrations/dice-so-nice.js";
import { CompendiumBrowserOverride } from "./homebrew/compendium/compendium-browser.js";
import { addEnrichers } from "./enrichers/text-enrich.js";
import { PMTTRPGGamePause } from "./apps/game-pause.js";

const { Actors, Items } = foundry.documents.collections;
const { renderTemplate } = foundry.applications.handlebars;

/* -------------------------------------------- */
/*  Foundry VTT Initialization                  */
/* -------------------------------------------- */

Hooks.once("init", async function() {
  console.log(`Initializing Project Moon TTRPG!`);

  game.projectmoonttrpg = {
    ActorPMTTRPG,
    ItemPMTTRPG,
    TokenPMTTRPG,
    TokenRulerPMTTRPG,
    rollItemMacro,
    PMTTRPGUtility,
    targeting: PMTTRPGTargetingAPI,
    statusMacros: PMTTRPGStatusMacroAPI,
    clash: PMTTRPGClashAPI,
    opportunity: {
      analyzeOpportunityMovement,
      normalizeFoundryOpportunityPath,
      createOpportunitySession,
      createOpportunitySessionFromMovement,
      createOpportunitySessionFromCheckpoints,
      presentOpportunitySession,
      handleOpportunityDecision,
      handleOpportunityForcePass,
      forcePassPendingOpportunities,
      bindOpportunitySessionMovementId,
      waitForOpportunityCheckpointResolution,
      decideOpportunityPass,
      decideOpportunityAttack,
      resolveOpportunityAttackDecision,
      finalizeOpportunityAttackFromClash,
      getOpportunitySession,
      getCurrentCheckpoint,
      getOpportunityDecision,
      getAwaitingAttackDecisions,
      advanceCheckpoint,
      markOpportunityAttackResolved,
      cancelOpportunitySession,
      expireOpportunitySession,
      completeOpportunitySession,
      isAdministrativeMovementActive,
      setAdministrativeMovementHeld,
    },
    eeFlags: eeFlagsAPI,
    easyEffects: {
      buildEasyEffectsFromHostEffects,
      isEasyEffectsSyncDirty,
      splitManagedRegion,
      syncEasyEffectsFromHostEffects,
    },
    rules: {
      registerRuleContributionProvider,
      unregisterRuleContributionProvider,
      listRuleContributionProviders,
      getRuleSubject,
      resolveRuleProfile,
    },
    movement: {
      registerMovementProcessor,
      unregisterMovementProcessor,
      listMovementProcessors,
      getPendingMovement,
      pendingMovementView,
      wasMovementActionProcessed,
      markMovementActionProcessed,
      pickCanvasPoint,
      MOVEMENT_NATURES,
      FORCED_MOVEMENT_ACTION,
    },
    grapple: {
      listGrappleRelationships,
      findRelationshipForTarget,
      isGrappleImmune,
      getGrappleRestrictions,
    },
    declareActorAction,
    actions: {
      declareActorAction,
      declareManualEconomy,
      registerActionDeclarationProcessor,
      unregisterActionDeclarationProcessor,
      listActionDeclarationProcessors,
      applyDeclaredActorUpdate,
      applyDeclaredOwnedItemUpdate,
      ACTION_KINDS,
      ECONOMY_TYPES,
      ACTION_DEFINITIONS,
      ACTION_GROUPS,
      openActionMenu,
      getEligibleAttackWeapons,
      getEligibleOutfits,
      getEligibleUseTools,
      registerActionProvider,
      unregisterActionProvider,
      listActionProviders,
      collectProvidedActions,
      registerActionMenuCategory,
      unregisterActionMenuCategory,
      listActionMenuCategories,
      registerCustomActionExecutor,
      unregisterCustomActionExecutor,
      executeCustomAction,
      bindings: {
        listSourceBindings,
        listAvailableBindingSlots,
        bindSourceSlot,
        unbindSourceSlot,
        findBindingForTarget,
      },
    },
  };

  CONFIG.PMTTRPG = PMTTRPG;
  CONFIG.Actor.documentClass = ActorPMTTRPG;
  CONFIG.Item.documentClass = ItemPMTTRPG;
  CONFIG.Token.objectClass = TokenPMTTRPG;
  CONFIG.Token.rulerClass = TokenRulerPMTTRPG;
  CONFIG.ui.compendium = CompendiumBrowserOverride;
  registerTokenHUDPMTTRPG();
  registerOwnedContentRuleProvider({ isActive: isAlwaysActiveParticipant });
  registerGrapple();
  registerPlannedMovement({
    isAdministrative: isAdministrativeMovementActive,
    hasOpportunityLock: hasOpportunityTokenLock,
  });
  game.projectmoonttrpg.TokenDocumentPMTTRPG = registerTokenDocumentPMTTRPG();
  registerTokenStatusBadges();
  registerTokenActionStateBadges();
  registerSheetCombatRefresh();
  CONFIG.Item.compendiumIndexFields = [...new Set([...CONFIG.Item.compendiumIndexFields, "system.reduceStatus"])];
  CONFIG.Item.typeLabels = foundry.utils.mergeObject(CONFIG.Item.typeLabels ?? {}, {
    status: game.i18n.localize("TYPES.Item.status"),
    skill: game.i18n.localize("TYPES.Item.skill"),
    effect: game.i18n.localize("TYPES.Item.effect"),
    augment: game.i18n.localize("TYPES.Item.augment"),
    tool: game.i18n.localize("TYPES.Item.tool")
  });

  // Register sheet application classes
  Actors.unregisterSheet("core", foundry.appv1.sheets.ActorSheet);
  Actors.registerSheet("projectmoonttrpg", PMTTRPGCharacterSheet, {
    types: ['character'],
    makeDefault: true,
    label: "PMTTRPG.CharacterSheet"
  });
  Actors.registerSheet("projectmoonttrpg", PMTTRPGActorNpcSheet, {
    types: ['npc'],
    makeDefault: true,
    label: "PMTTRPG.NpcSheet"
  });
  Items.unregisterSheet("core", foundry.appv1.sheets.ItemSheet);
  Items.registerSheet("projectmoonttrpg", PMTTRPGItemSheet, { makeDefault: false });
  Items.registerSheet("projectmoonttrpg", PMTTRPGWeaponItemSheet, {
    types: ['weapon'],
    makeDefault: true
  });
  Items.registerSheet("projectmoonttrpg", PMTTRPGSkillItemSheet, {
    types: ['skill'],
    makeDefault: true
  });
  Items.registerSheet("projectmoonttrpg", PMTTRPGOutfitItemSheet, {
    types: ['outfit'],
    makeDefault: true
  });
  Items.registerSheet("projectmoonttrpg", PMTTRPGAmmunitionItemSheet, {
    types: ['ammunition'],
    makeDefault: true
  });
  Items.registerSheet("projectmoonttrpg", PMTTRPGToolItemSheet, {
    types: ['tool'],
    makeDefault: true
  });
  Items.registerSheet("projectmoonttrpg", PMTTRPGEffectItemSheet, {
    types: ['effect'],
    makeDefault: true
  });
  Items.registerSheet("projectmoonttrpg", PMTTRPGAugmentItemSheet, {
    types: ['augment'],
    makeDefault: true
  });

  PMTTRPGRegisterHelpers.init();

  let combatPMTTRPG = new CombatSidebarPMTTRPG();
  combatPMTTRPG.startup();
  registerCombatMovement();

  /**
   * Track the system version upon which point a migration was last applied
   */
  game.settings.register("projectmoonttrpg", "worldSchemaVersion", {
    name: "World Schema Version",
    scope: "world",
    config: false,
    type: Number,
    default: 0
  });

  // Configurable system settings.

  let browserDefaultColor = false;
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    browserDefaultColor = true;
  }

  game.settings.register("projectmoonttrpg", "sanityFormula", {
    name: game.i18n.localize("PMTTRPG.Settings.sanityFormula.name"),
    hint: game.i18n.localize("PMTTRPG.Settings.sanityFormula.hint"),
    scope: 'world',
    config: true,
    type: new foundry.data.fields.StringField({
      choices: {
        "cr": "CR: [15 + (Prudence*3)]",
        "maxos1": "Maxo's Quickfix 1: [15 + (Rank*3) + (Prudence*3)]",
        "maxos2": "Maxo's Quickfix 2: [15 + (Prudence*6)]",
      },
      blank: false,
      required: true
    }),
    default: 'cr',
    onChange: () => window.location.reload()
  });

  registerFallingSetting();
  registerStatusTraySettings();
  registerTokenStatusBadgeSettings();
  registerActionFeedbackSettings();
  registerOpportunityClientControls();
  registerFactions();
  try {
    registerWorldEasyEffectsSettings();
  } catch (err) {
    console.error("[PMTTRPG] Failed to register World EasyEffects settings:", err);
  }

  // Preload template partials.
  preloadHandlebarsTemplates();

  registerEasyEffectsHooks();
  registerActorScriptHooks();
  registerClashChatListeners();
  registerOpportunityPromptListeners();
  registerOpportunityOrchestrator();
  registerDeclarationOnActionEmit();
  registerReactionUseCounter();
  registerActionFeedback();
  registerActionFeedbackFloatingText();
  registerDisengagePresentation();
  registerAssistPresentation();
  registerProtect();
  registerCoverPresentation();
  registerReadyPresentation();
  registerGrapplePresentation();
  registerDelayIntent();

  CompendiumBrowserOverride.init();
  HomebrewSettings.register();
  HomebrewRegistry.registerAll();

  addEnrichers();
});

Hooks.on("renderGamePause", function(app, html) {
  const icon = html.querySelector("#pause > img");

  if (!icon) return;

  // Mark it for our custom styling.
  icon.classList.remove("fa-spin");
  icon.classList.add("system-pause-logo");

  icon.src = "systems/projectmoonttrpg/assets/pmttrpg-foundry-logo.webp";
})

Hooks.once("ready", async function() {
  const migrationRunner = new MigrationRunner(MigrationList.constructAll());
  if (game.user?.isGM && migrationRunner.needsMigration()) {
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: game.i18n.localize("PMTTRPG.Migrations.ConfirmTitle") },
      content: `<p>${game.i18n.localize("PMTTRPG.Migrations.ConfirmText")}</p>`,
      rejectClose: false,
      modal: true,
    });

    if (confirmed) {
      ui.notifications?.info?.(game.i18n.localize("PMTTRPG.Migrations.Starting"), {
        format: { version: game.system.version },
      });
      await migrationRunner.runMigration();
      for( const pack of game.packs ) {
        console.log(pack);
        await migrationRunner.runCompendiumMigration(pack);
      }
    }
  }

  registerStatusTray();
  registerChoiceDialogSocket();
  registerGmRouteSocket();

  const clearEffectCatalogCache = (item) => {
    if (item?.type !== 'effect') return;
    if (PMTTRPGEffectItemSheet && PMTTRPGEffectItemSheet._effectCatalogCache) {
      delete PMTTRPGEffectItemSheet._effectCatalogCache.weapon;
      delete PMTTRPGEffectItemSheet._effectCatalogCache.outfit;
      delete PMTTRPGEffectItemSheet._effectCatalogCache.skill;
      delete PMTTRPGEffectItemSheet._effectCatalogCache.augment;
    }
  };

  Hooks.on('createItem', clearEffectCatalogCache);
  Hooks.on('updateItem', clearEffectCatalogCache);
  Hooks.on('deleteItem', clearEffectCatalogCache);

  // Wait to register hotbar drop hook on ready so that modules could register earlier if they want to
  Hooks.on("hotbarDrop", (bar, data, slot) => {
    //overwrite the default drop-to-hotbar behaviour for items
    if (data.type == "Item") {
      createPMTTRPGMacro(data, slot);
      return false;
    }
    else {
      return true
    }
  });

  CONFIG.PMTTRPG = PMTTRPG;

  // Add a lang class to the body.
  const lang = game.settings.get('core', 'language');
  $('html').addClass(`lang-${lang}`);

  // Update config.
  for (let [k,v] of Object.entries(CONFIG.PMTTRPG.rollResults)) {
    CONFIG.PMTTRPG.rollResults[k].label = game.i18n.localize(v.label);
  }

  // Handle sockets.
  game.socket.on('system.projectmoonttrpg', (data) => {
    if (!game.user.isGM) {
      return;
    }

    if (isChatUpdatePayload(data)) {
      applyChatUpdate(data);
      return;
    }

    // Update the move counter if a player made a move. Requires a GM account
    // to be logged in currently for the socket to work. If GM account is the
    // one that made the move, that happens directly in the actor update.
    if (data?.combatantUpdate) {
      game.combat.updateEmbeddedDocuments('Combatant', Array.isArray(data.combatantUpdate) ? data.combatantUpdate : [data.combatantUpdate]);
      ui.combat.render();
    }
  });
});

Hooks.on('createChatMessage', async (message, options, id) => {
  // TODO: expand this to work with multiple rolls.
  if (message?.rolls?.length) {
    // Limit this to a single user.
    let firstGM = game.users.find(u => u.active && u.role == CONST.USER_ROLES.GAMEMASTER);
    if (!game.user.isGM || !firstGM || game.user.id !== firstGM.id) return;
    // Exit early if this is a rollable table.
    if (message?.flags?.core?.RollTable) return;
    // Since Clash has its own card, don't rewrite content or inject buttons.
    // To use a damage strip, include chat-buttons.html and set damageType (+ damageButtons: true).
    if (message?.flags?.projectmoonttrpg?.isClash) return;
    if (message?.flags?.projectmoonttrpg?.damageButtons) return;
    // Retrieve the roll.
    let r = message.rolls[0] ?? null;
    // Re-render the roll.
    if (r) {
      r.render().then(rTemplate => {
        const existingType = message.flags?.projectmoonttrpg?.damageType ?? null;
        let damageType = existingType;
        if (!isSelectableDamageType(damageType)) {
          const speakerActor = actorFromSpeaker(message.speaker);
          damageType = getActorWeaponDamageType(speakerActor) ?? "none";
        }
        // Render the damage buttons.
        renderTemplate(`systems/projectmoonttrpg/templates/parts/chat-buttons.html`, { damageType }).then(buttonTemplate => {
          if (message?.flags?.projectmoonttrpg?.damageButtons) return;
          if (message?.flags?.projectmoonttrpg?.isClash) return;
          // Update the chat message with the appended buttons.
          message.update({
            content: rTemplate + buttonTemplate,
            'flags.projectmoonttrpg.damageButtons': true,
            'flags.projectmoonttrpg.damageType': damageType,
          })
          // Update the chat log scroll position.
            .then(() => ui.chat.scrollBottom());
        })
      });
    }
  }
});

Hooks.on('renderChatMessageHTML', (app, html, data) => {
  // Determine visibility.
  let chatData = app;
  const whisper = chatData.whisper || [];
  const isBlind = whisper.length && chatData.blind;
  const isVisible = (whisper.length) ? game.user.isGM || whisper.includes(game.user.id) || (!isBlind) : true;
  if (!isVisible) {
    html.querySelectorAll('.dice-formula').forEach(e => e.innerText = '???');
    html.querySelectorAll('.dice-total').forEach(e => e.innerText = '?');
    html.querySelectorAll('.dice-tooltip').forEach(e => e.remove());
  }

  chat.displayChatActionButtons(app, html, data);
});

Hooks.on('renderChatLog', (app, html, data) => chat.activateChatListeners(html));
Hooks.on('renderChatPopout', (app, html, data) => chat.activateChatListeners(html));

/* -------------------------------------------- */
/*  Foundry VTT Setup                           */
/* -------------------------------------------- */

/**
 * This function runs after game data has been requested and loaded from the servers, so documents exist
 */
Hooks.once("setup", function() {

  // Localize CONFIG objects once up-front
  const toLocalize = [
    "abilities"
  ];
  for (let o of toLocalize) {
    CONFIG.PMTTRPG[o] = Object.entries(CONFIG.PMTTRPG[o]).reduce((obj, e) => {
      obj[e[0]] = game.i18n.localize(e[1]);
      return obj;
    }, {});
  }
});

/* -------------------------------------------- */
/*  Actor Updates                               */
/* -------------------------------------------- */
Hooks.on('createActor', async (actor, options, id) => {
  if (id !== game.user.id) return;

  // Prepare updates object.
  let updates = {};

  if (actor.type == 'character') {
    // Allow the character to levelup up when their level changes.
    await actor.setFlag('projectmoonttrpg', 'levelup', true);

    // Get the item moves as the priority.
    let moves = game.items.filter(i => i.type == 'move' && (i.system.moveType == 'basic' || i.system.moveType == 'special'));
    const compendium = await PMTTRPGUtility.loadCompendia('basic-moves');
    let actorMoves = [];

    actorMoves = actor.items.filter(i => i.type == 'move');

    // Get the compendium moves next.
    let moves_compendium = compendium.filter(m => {
      const notTaken = actorMoves.filter(i => i.name == m.name);
      return notTaken.length < 1;
    });
    // Append compendium moves to the item moves.
    let moves_list = moves.map(m => {
      return m.name;
    })
    for (let move of moves_compendium) {
      if (!moves_list.includes(move.name)) {
        moves.push(move);
        moves_list.push(move.name);
      }
    }

    // Sort the moves and build our groups.
    moves.sort((a, b) => {
      const aSort = a.name.toLowerCase();
      const bSort = b.name.toLowerCase();
      if (aSort < bSort) {
        return -1;
      }
      if (aSort > bSort) {
        return 1;
      }
      return 0;
    });

    // Add default look.
    updates['system.details.look'] = game.i18n.localize('PMTTRPG.DefaultLook');

    // Link the token.
    updates['token.actorLink'] = true;

    // Add to the actor.
    const movesToAdd = moves.map(m => foundry.utils.duplicate(m));

    // Only execute the function once.
    const owners = [];
    Object.entries(actor.permission).forEach(([uid, role]) => {
      // @todo unhardcode this role ID (owner).
      if (role == 3) owners.push(uid);
    });
    const isOwner = owners.includes(game.user.id);
    // @todo improve this to better handle multiple GMs/owers.
    const allowMoveAdd = game.user.isGM || (isOwner && game.users.filter(u => u.role == CONST.USER_ROLES.GAMEMASTER && u.document.active).length < 1);

    // If there are moves and we haven't already add them, add them.
    if (movesToAdd.length > 0 && allowMoveAdd) {
      await actor.createEmbeddedDocuments('Item', movesToAdd, {});
      console.log(movesToAdd);
    }
  }

  if (updates && Object.keys(updates).length > 0) {
    await actor.update(updates);
  }
});

Hooks.on('createItem', async (item, options, id) => {

})

Hooks.on('preUpdateActor', (actor, updateData, options, id) => {
  if (actor.type == 'character') {
    // Allow the character to levelup up when their level changes.
    if (updateData.system && updateData.system.attributes && updateData.system.attributes.level) {
      if (updateData.system.attributes.level.value > actor.system.attributes.level.value) {
        actor.setFlag('projectmoonttrpg', 'levelup', true);
      }
    }
  }
});

/* -------------------------------------------- */
/*  Level Up Listeners                          */
/* -------------------------------------------- */
Hooks.on('renderDialog', (dialog, html, options) => {
  // If this is the levelup dialog, we need to add listeners to it.
  if (dialog.id && dialog.id == 'level-up') {
    // If an ability score is chosen, we need to update the available options.
    html.find('.cell--ability-scores select').on('change', () => {
      // Build the list of selected score values.
      let scores = [];
      html.find('.cell--ability-scores select').each((index, item) => {
        let $self = $(item);
        const val = parseInt($self.val())
        if (!isNaN(val)) {
          scores.push(val);
        } else {
          const val = parseInt($self.find('option:selected').val())
          if (!isNaN(val)) {
            scores.push(val);
          }
        }
      });
      // Loop over the list again, disabling invalid options.
      html.find('.cell--ability-scores select').each((index, item) => {
        let $self = $(item);
        // Loop over the options in the select to get the possible value counts
        const valueCounts = {}
        $self.find('option').each((opt_index, opt_item) => {
          const $opt = $(opt_item);
          const val = parseInt($opt.attr('value'));
          if (valueCounts[val]) {
            valueCounts[val] ++
          } else {
            valueCounts[val] = 1
          }
        })
      });
    })
  }
});

Hooks.once('diceSoNiceReady', async (dice3d) => {
  await registerDiceSoNice(dice3d);
});

/* -------------------------------------------- */
/*  Hotbar Macros                               */
/* -------------------------------------------- */

/**
 * Create a Macro from an Item drop.
 * Get an existing item macro if one exists, otherwise create a new one.
 * @param {Object} data     The dropped data
 * @param {number} slot     The hotbar slot to use
 * @returns {Promise}
 */
async function createPMTTRPGMacro(data, slot) {
  // First, determine if this is a valid owned item.
  if (data.type !== "Item") return;
  if (!data.uuid.includes('Actor.') && !data.uuid.includes('Token.')) {
    return ui.notifications.warn("You can only create macro buttons for owned Items");
  }
  // If it is, retrieve it based on the uuid.
  const item = await Item.fromDropData(data);

  // Create the macro command
  // @todo refactor this to use uuids and folders.
  const command = `game.projectmoonttrpg.rollItemMacro("${item.name}");`;
  let macro = game.macros.find(m => (m.name === item.name) && (m.command === command));
  if (!macro) {
    macro = await Macro.create({
      name: item.name,
      type: "script",
      img: item.img,
      command: command,
      flags: {
        "projectmoonttrpg.itemMacro": true,
        "projectmoonttrpg.itemUuid": data.uuid
      }
    });
  }
  game.user.assignHotbarMacro(macro, slot);
  return false;
}

/**
 * Create a Macro from an Item drop.
 * Get an existing item macro if one exists, otherwise create a new one.
 * @param {string} itemData
 * @return {Promise}
 */
function rollItemMacro(itemData) {
  // Reconstruct the drop data so that we can load the item.
  // @todo this section isn't currently used, the name section below is used.
  if (itemData.includes('Actor.') || itemData.includes('Token.')) {
    const dropData = {
      type: 'Item',
      uuid: itemData
    };
    Item.fromDropData(dropData).then(item => {
      // Determine if the item loaded and if it's an owned item.
      if (!item || !item.parent) {
        const itemName = item?.name ?? itemData;
        return ui.notifications.warn(`Could not find item ${itemName}. You may need to delete and recreate this macro.`);
      }

      // Trigger the item roll
      item.roll();
    });
  }
  // Load item by name from the actor.
  else {
    const speaker = ChatMessage.getSpeaker();
    const itemName = itemData;
    const actor = actorFromSpeaker(speaker);
    const item = actor ? actor.items.find(i => i.name === itemName) : null;
    if (!item) return ui.notifications.warn(`Your controlled Actor does not have an item named ${itemName}`);

    // Trigger the item roll
    return item.roll();
  }
}
