import {
  RESISTANCE_DAMAGE_TYPES,
  buildResistanceOverrideMap,
  isResistanceNoun,
  normalizeDamageType,
  normalizeResistanceLevel,
} from "./resistances.js";
import {
  normalizeBurstTrigger,
  normalizeClashStanceTrigger,
  normalizeDepletedTrigger,
  normalizeTakingDamageTrigger,
  normalizeDealingDamageTrigger,
  normalizeBeingHealedTrigger,
  normalizeHealTrigger,
  normalizeOnRollTrigger,
} from "./filters.js";
import {
  canonicalizeProcName,
  isReservedProcBindName,
  isReservedProcName,
  normalizeProcTrigger,
} from "./proc.js";
import { isAlwaysActiveResource, isApplyPoolNoun, isBonusNoun, isRegenNoun, isReservedNoun, isResourceNoun, lookupNoun, nounAllowsOp, resolveApplyPool} from "./nouns.js";
import { tokenize, tokenizeExpression, LexError } from "./lexer.js";
import { parseDiceFormulaOverride } from "./dice-formula.js";
import { ACTION_KINDS } from "../action-economy/kinds.js";

const SINGLE_TARGETS = new Set(["self", "target", "ally", "attacker", "originator", "burster", "burstee", "healer"]);
const MULTI_TARGETS  = new Set(["enemies", "allies", "all"]);
const ALL_TARGETS    = new Set([...SINGLE_TARGETS, ...MULTI_TARGETS]);
const SET_FILTER_WORDS = new Set(["within", "adjacent", "except"]);
const STATEMENT_END_TOKENS = new Set(["SEMICOLON", "NEWLINE", "EOF", "TRIGGER", "RBRACE"]);
const FLAG_KEYWORDS  = new Set(["isStaggered", "isPanicking", "hasStatus", "hasFlag"]);
const FLAG_HOSTS = new Set([...SINGLE_TARGETS, "event", "item", "combat"]);
const MUL_OPS = new Set(["*", "/", "%", "//", "//f", "//c"]);
const EXPR_PATH_ROOTS = new Set([
  "self", "target", "ally", "attacker", "originator", "burster", "burstee", "healer",
  "damage", "incoming", "heal", "item", "clash", "changed", "burst", "depleted", "moved", "roll", "pendingRoll", "proc",
  "round", "combat", "event", "action",
]);
const SINGLE_TARGET_HINT = "self/target/ally/attacker/originator/burster/burstee/healer";
const REACTION_KIND_WORDS = new Set(["universal", "block", "evade", "counter"]);
const ACTION_KIND_IDS = new Set(Object.values(ACTION_KINDS));

const NUMERIC_COMPARE_OPS = new Set([">", "<", ">=", "<="]);

function packConditions(conditions) {
  if (!conditions?.length) return null;
  if (conditions.length === 1) return conditions[0];
  return { type: "And", conditions };
}

function readSetFilters(p, readAmount) {
  const filters = [];
  while (isSetFilterTok(p.peek())) {
    const word = p.advance().value;
    if (word === "within") {
      const amount = readAmount();
      if (hasDice(amount)) throw new ParseError("A 'within' distance can't be a dice roll", p.peek());
      expectWord(p, "of");
      filters.push({ kind: "within", amount, of: readSetFilterRole(p, "within N of") });
    } else if (word === "adjacent") {
      expectWord(p, "to");
      filters.push({ kind: "adjacent", to: readSetFilterRole(p, "adjacent to") });
    } else {
      filters.push({ kind: "except", actor: readSetFilterRole(p, "except") });
    }
  }
  return filters;
}

function hasDice(node) {
  if (!node || typeof node !== "object") return false;
  if (node.type === "DICE" || node.type === "Dice") return true;
  return Object.values(node).some(hasDice);
}

function isSetFilterTok(tok) {
  return tok?.type === "IDENT" && SET_FILTER_WORDS.has(tok.value);
}

function expectWord(p, word) {
  const tok = p.peek();
  if (tok?.value !== word) throw new ParseError(`Expected '${word}' but got '${tok?.value}'`, tok);
  p.advance();
}

function readSetFilterRole(p, after) {
  const tok = p.peek();
  if (!SINGLE_TARGETS.has(tok?.value)) {
    throw new ParseError(`Expected one character (${SINGLE_TARGET_HINT}) after '${after}', got '${tok?.value}'`, tok);
  }
  return p.advance().value;
}

export {
  canonicalizeProcName,
  isReservedProcName,
  isReservedProcBindName,
  normalizeProcTrigger,
} from "./proc.js";

export function parse(source) {
  const tokens = tokenize(source);
  return new Parser(tokens).parseScript();
}

class Parser {
  constructor(tokens) { this.tokens = tokens; this.pos = 0; this.loopNames = []; }

  skipNewlines() {
    while (this.tokens[this.pos]?.type === "NEWLINE") this.pos++;
  }

  _peekOffset(offset = 0) {
    let i = this.pos;
    for (let n = 0; n <= offset; n++) {
      while (this.tokens[i]?.type === "NEWLINE") i++;
      if (n === offset) return this.tokens[i];
      i++;
    }
    return this.tokens[i];
  }

  peek() { return this._peekOffset(); }

  _parseOptionalOnOrToTarget() {
    if (!(this.check("KEYWORD", "on") || this.check("KEYWORD", "to"))) return null;
    this.consume("KEYWORD");
    const tok = this.peek();
    if (tok.type !== "VARIABLE" && !ALL_TARGETS.has(tok.value)) {
      throw new ParseError(`Expected target after 'on'/'to', got '${tok.value}'`, tok);
    }
    const target = tok.type === "VARIABLE" ? `$${this.advance().value}` : this.consume("KEYWORD").value;
    if (MULTI_TARGETS.has(target)) return this._parseOptionalSetFilters(target);
    if (isSetFilterTok(this.peek())) {
      throw new ParseError(`'${this.peek().value}' only works after enemies, allies or all`, this.peek());
    }
    return target;
  }

  _parseOptionalSetFilters(base) {
    const filters = readSetFilters(this, () => this._parseAmountExpr({ required: true }));
    return filters.length ? { type: "Set", base, filters } : base;
  }

  _parseListRef(after) {
    if (this.check("VARIABLE")) return `$${this.consume("VARIABLE").value}`;
    const tok = this.peek();
    if (tok.type !== "KEYWORD" || !MULTI_TARGETS.has(tok.value)) {
      throw new ParseError(`Expected enemies, allies, all or a $list after '${after}', got '${tok.value}'`, tok);
    }
    return this._parseOptionalSetFilters(this.consume("KEYWORD").value);
  }

  /** Actor role passed as `target` in the nested proc. */
  _parseOptionalProcTarget() {
    if (!this.check("KEYWORD", "targeting")) return null;
    this.consume("KEYWORD", "targeting");
    const tok = this.peek();
    if (!SINGLE_TARGETS.has(tok.value)) {
      throw new ParseError(
        `Expected proc target (${SINGLE_TARGET_HINT}), got '${tok.value}'`,
        tok
      );
    }
    return this.consume("KEYWORD").value;
  }

  /** `before` / `after` [resistances], or `defaultTiming` if omitted. */
  _parseOptionalResistanceTiming(defaultTiming) {
    if (!(this.check("KEYWORD", "before") || this.check("KEYWORD", "after"))) {
      return defaultTiming;
    }
    const when = this.consume("KEYWORD").value;
    const tok = this.peek();
    const word = String(tok?.value ?? "").toLowerCase();
    if (
      !(tok && (tok.type === "IDENT" || tok.type === "KEYWORD")
        && (word === "resistance" || word === "resistances"))
    ) {
      throw new ParseError(
        `Expected 'resistance' or 'resistances' after '${when}', got '${tok?.value}'`,
        tok ?? this.peek()
      );
    }
    this.advance();
    return when === "before" ? "before" : "after";
  }

  consume(type, value) {
    this.skipNewlines();
    const tok = this.tokens[this.pos];
    if (type && tok.type !== type)
      throw new ParseError(`Expected ${type} but got ${tok.type} ('${tok.value}')`, tok);
    if (value !== undefined && tok.value !== value)
      throw new ParseError(`Expected '${value}' but got '${tok.value}'`, tok);
    this.pos++;
    return tok;
  }

  advance() {
    this.skipNewlines();
    const tok = this.tokens[this.pos];
    this.pos++;
    return tok;
  }

  /** `;`, newline(s), or next trigger / EOF. */
  consumeStatementEnd() {
    const start = this.pos;
    while (this.tokens[this.pos]?.type === "NEWLINE") this.pos++;
    const tok = this.tokens[this.pos];

    if (tok?.type === "SEMICOLON") {
      this.pos++;
      while (this.tokens[this.pos]?.type === "NEWLINE") this.pos++;
      return;
    }

    if (this.pos > start) return;

    if (tok?.type === "EOF" || tok?.type === "TRIGGER" || tok?.type === "RBRACE") return;

    throw new ParseError(
      `Expected ';' or newline to end statement, got ${tok.type} ('${tok.value}')`,
      tok
    );
  }

  check(type, value) {
    const tok = this.peek();
    return tok.type === type && (value === undefined || tok.value === value);
  }

  checkAny(type, values) { return values.some(v => this.check(type, v)); }

  // ── Status name ────────────────────────────────────────────────────────────
  parseStatusName() {
    if (this.check("STRING")) return this.consume("STRING").value;
    // Bare names and dotted document UUIDs.
    if (this.check("IDENT")) {
      let name = this.consume("IDENT").value;
      while (this.check("DOT") && this._peekOffset(1)?.type === "IDENT") {
        this.consume("DOT");
        name += `.${this.consume("IDENT").value}`;
      }
      return name;
    }
    if (this.check("KEYWORD")) {
      const tok = this.peek();
      throw new ParseError(
        `'${tok.value}' is reserved; quote it as a status name, e.g. "${tok.value}"`,
        tok
      );
    }
    throw new ParseError(`Expected status name, got '${this.peek().value}'`, this.peek());
  }

  isStatusNameToken() {
    return this.check("STRING") || (this.check("IDENT") && !isReservedNoun(this.peek().value));
  }

  _isFlagWordTok(tok) {
    return !!tok && (tok.type === "IDENT" || tok.type === "KEYWORD")
      && String(tok.value).toLowerCase() === "flag";
  }

  _isFlagWord() {
    return this._isFlagWordTok(this.peek());
  }

  _consumeFlagWord() {
    if (!this._isFlagWord()) {
      throw new ParseError(`Expected 'flag', got '${this.peek().value}'`, this.peek());
    }
    return this.advance().value;
  }

  _parseFlagKey({ allowBare = false } = {}) {
    if (this.check("STRING")) {
      const key = this.consume("STRING").value;
      if (!String(key).length) {
        throw new ParseError("Flag key cannot be empty", this.peek());
      }
      return key;
    }
    if (allowBare && this.check("IDENT")) return this.consume("IDENT").value;
    throw new ParseError(`Expected flag key string, got '${this.peek().value}'`, this.peek());
  }

  _isFlagHostAhead() {
    const tok = this.peek();
    if (tok?.type === "VARIABLE") return true;
    return !!tok && FLAG_HOSTS.has(tok.value) && (tok.type === "KEYWORD" || tok.type === "IDENT");
  }

  _parseFlagHost() {
    const tok = this.peek();
    if (tok?.type === "VARIABLE") return `$${this.advance().value}`;
    if (MULTI_TARGETS.has(tok?.value)) {
      throw new ParseError(`Flags cannot target '${tok.value}'; use a single host`, tok);
    }
    if (!this._isFlagHostAhead()) {
      throw new ParseError(
        `Expected flag host (event/item/combat/${SINGLE_TARGET_HINT}), got '${tok?.value}'`,
        tok
      );
    }
    return this.advance().value;
  }

  _parseRequiredFlagHost() {
    if (!this.check("KEYWORD", "on")) {
      throw new ParseError(`Expected 'on <host>' after flag key, got '${this.peek().value}'`, this.peek());
    }
    this.consume("KEYWORD", "on");
    return this._parseFlagHost();
  }

  _parseFlagValue() {
    if (this.check("STRING")) return { type: "STRING", value: this.consume("STRING").value };
    if (this.check("IDENT", "true") || this.check("IDENT", "false")) {
      return { type: "BOOLEAN", value: this.consume("IDENT").value === "true" };
    }
    if (this.check("MATHOP", "-") && this._peekOffset(1)?.type === "NUMBER") {
      this.advance();
      return { type: "NUMBER", value: -Number(this.consume("NUMBER").value) };
    }
    if (this.check("NUMBER")) return { type: "NUMBER", value: Number(this.consume("NUMBER").value) };
    if (this.check("ACCESSOR")) {
      return { type: "ACCESSOR", expr: parseAccessorExpression(this.consume("ACCESSOR").value) };
    }
    if (this.check("VARIABLE")) {
      return { type: "ACCESSOR", expr: { type: "Variable", name: this.consume("VARIABLE").value } };
    }
    if (this.check("IDENT", "N") || this.check("KEYWORD", "N")) {
      this.advance();
      return { type: "EFFECT_N" };
    }
    throw new ParseError(`Expected flag value, got '${this.peek().value}'`, this.peek());
  }

  parseSetFlagAction() {
    this.consume("IDENT", "set");
    return this._parseSetFlagTail();
  }

  _parseSetFlagTail() {
    this._consumeFlagWord();
    const key = this._parseFlagKey({ allowBare: false });
    const host = this._parseRequiredFlagHost();
    this.consume("KEYWORD", "to");
    const amount = this._parseFlagValue();
    return {
      type: "Action",
      verb: "set",
      noun: "flag",
      argument: key,
      amount,
      per: null,
      target: host,
      pool: null,
    };
  }

  parseClearFlagAction() {
    this.consume("IDENT", "clear");
    this._consumeFlagWord();
    const key = this._parseFlagKey({ allowBare: false });
    const host = this._parseRequiredFlagHost();
    return {
      type: "Action",
      verb: "clear",
      noun: "flag",
      argument: key,
      amount: null,
      per: null,
      target: host,
      pool: null,
    };
  }

  // `by` is optional; default delta is 1.
  _parseIncreaseReduceFlagTail(verb) {
    this._consumeFlagWord();
    const key = this._parseFlagKey({ allowBare: false });
    const host = this._parseRequiredFlagHost();
    let amount = { type: "NUMBER", value: 1 };
    if (this.check("KEYWORD", "by")) {
      this.consume("KEYWORD", "by");
      amount = this._parseAmountExpr({ required: true });
    }
    return {
      type: "Action",
      verb,
      noun: "flag",
      argument: key,
      amount,
      per: null,
      target: host,
      pool: null,
    };
  }

  // ── Top level ──────────────────────────────────────────────────────────────
  parseScript() {
    const blocks = [];
    this.skipNewlines();
    while (!this.check("EOF")) {
      blocks.push(this.parseBlock());
      this.skipNewlines();
    }
    return { type: "Script", blocks };
  }

  parseBlock() {
    const triggerTok = this.consume("TRIGGER");
    const rawTrigger = triggerTok.value;
    let { trigger, damageFilter } = normalizeTakingDamageTrigger(rawTrigger);
    let burstFilter = null;
    let depletedFilter = null;
    let clashStanceFilter = null;
    let rollFilter = null;
    let healFilter = null;
    if (!damageFilter && trigger === String(rawTrigger ?? "").trim()) {
      const dealing = normalizeDealingDamageTrigger(rawTrigger);
      if (dealing.matched) {
        if (dealing.error) throw new ParseError(dealing.error, triggerTok);
        trigger = dealing.trigger;
        damageFilter = dealing.damageFilter;
      } else {
      const heal = normalizeHealTrigger(rawTrigger);
      const beingHealed = heal.matched ? null : normalizeBeingHealedTrigger(rawTrigger);
      if (heal.matched) {
        trigger = heal.trigger;
        healFilter = heal.healFilter;
      } else if (beingHealed?.matched) {
        trigger = beingHealed.trigger;
        healFilter = beingHealed.healFilter;
      } else {
        const depleted = normalizeDepletedTrigger(rawTrigger);
        if (depleted.matched) {
          trigger = depleted.trigger;
          depletedFilter = depleted.depletedFilter;
        } else {
          const clashStance = normalizeClashStanceTrigger(rawTrigger);
          if (clashStance.matched) {
            trigger = clashStance.trigger;
            clashStanceFilter = clashStance.clashStanceFilter;
          } else {
            const burst = normalizeBurstTrigger(rawTrigger);
            if (burst.matched) {
              trigger = burst.trigger;
              burstFilter = burst.burstFilter;
            } else {
              const onRoll = normalizeOnRollTrigger(rawTrigger);
              if (onRoll.matched) {
                trigger = onRoll.trigger;
                rollFilter = onRoll.rollFilter;
              } else {
                const proc = normalizeProcTrigger(rawTrigger);
                if (proc.matched) trigger = proc.trigger;
              }
            }
          }
        }
      }
      }
    }
    const statements = [];
    this.skipNewlines();
    while (!this.check("EOF") && !this.check("TRIGGER")) {
      statements.push(this.parseStatement());
      this.skipNewlines();
    }
    if (trigger === "Always Active") {
      for (const stmt of statements) this._assertAlwaysActiveSafe(stmt);
    } else {
      for (const stmt of statements) this._rejectDiceFormulaOutsideAlwaysActive(stmt);
    }
    return {
      type: "Block",
      trigger,
      damageFilter,
      burstFilter,
      depletedFilter,
      clashStanceFilter,
      rollFilter,
      healFilter,
      statements,
    };
  }

  _rejectDiceFormulaOutsideAlwaysActive(stmt) {
    if (stmt?.body) this._rejectDiceFormulaOutsideAlwaysActive(stmt.body);
    for (const inner of stmt?.statements ?? []) this._rejectDiceFormulaOutsideAlwaysActive(inner);
    for (const action of stmt?.actions ?? []) {
      if (action?.verb === "set" && action?.noun === "diceFormula") {
        throw new ParseError(
          "'set dice formula' is only allowed in [Always Active]",
          this.peek()
        );
      }
    }
  }

  _isFormulaWord(tok) {
    return !!tok && (tok.type === "IDENT" || tok.type === "KEYWORD") && tok.value === "formula";
  }

  _isDiceFormulaDie(tok) {
    return !!tok
      && (tok.type === "IDENT" || tok.type === "KEYWORD")
      && ["attack", "block", "evade", "defense"].includes(tok.value);
  }

  _looksLikeSetDiceFormula() {
    if (!this.check("IDENT", "set")) return false;
    const t1 = this._peekOffset(1);
    const t2 = this._peekOffset(2);
    const t3 = this._peekOffset(3);
    if (t1?.type === "KEYWORD" && t1.value === "dice" && this._isFormulaWord(t2)) return true;
    return this._isDiceFormulaDie(t1)
      && t2?.type === "KEYWORD"
      && t2.value === "dice"
      && this._isFormulaWord(t3);
  }

  _parseSetDiceFormulaAction() {
    this.consume("IDENT", "set");
    let die = null;
    if (this._isDiceFormulaDie(this.peek())) {
      const next = this._peekOffset(1);
      const after = this._peekOffset(2);
      if (next?.type === "KEYWORD" && next.value === "dice" && this._isFormulaWord(after)) {
        die = this.advance().value;
      }
    }
    this.consume("KEYWORD", "dice");
    if (!this._isFormulaWord(this.peek())) {
      throw new ParseError(`Expected 'formula' after 'dice', got '${this.peek().value}'`, this.peek());
    }
    this.advance();
    if (this.check("KEYWORD", "to")) this.consume("KEYWORD", "to");
    return {
      type: "Action",
      verb: "set",
      noun: "diceFormula",
      argument: die,
      formula: this._parseDiceFormulaLiteral(),
      amount: null,
      per: null,
      target: null,
      pool: null,
    };
  }

  _parseDiceFormulaLiteral() {
    if (!this.check("DICE")) {
      throw new ParseError(
        `Expected a dice formula like 2d10+8[slash], got '${this.peek().value}'`,
        this.peek()
      );
    }
    let raw = this.consume("DICE").value;
    if (this.check("MATHOP") && (this.peek().value === "+" || this.peek().value === "-")) {
      const op = this.consume("MATHOP").value;
      if (!this.check("NUMBER")) {
        throw new ParseError(
          `Expected a number after '${op}' in dice formula, got '${this.peek().value}'`,
          this.peek()
        );
      }
      raw += op + this.consume("NUMBER").value;
    }
    if (this.check("FLAVOR")) raw += `[${this.consume("FLAVOR").value}]`;
    const parsed = parseDiceFormulaOverride(raw);
    if (!parsed) {
      throw new ParseError(
        `Expected a simple dice formula (NdX, NdX+P, or NdX-P) with an optional [flavor], got '${raw}'`,
        this.peek()
      );
    }
    return parsed;
  }

  _assertAlwaysActiveSafe(stmt) {
    if (stmt.type === "LetStatement" && !stmt.list) return;
    if (stmt.type === "LetStatement" || stmt.type === "ForEachStatement") {
      throw new ParseError(
        "[Always Active] can't read enemies, allies or all; use an event trigger",
        this.peek()
      );
    }
    if (stmt.type === "StatementGroup") {
      throw new ParseError(
        "[Always Active] does not allow '{ }'; put the 'require' on each statement",
        this.peek()
      );
    }
    if (stmt.reactionSpend) {
      throw new ParseError(
        "[Always Active] can't spend Reactions; use an event trigger",
        this.peek()
      );
    }
    if (stmt.type === "DialogStatement") {
      throw new ParseError(
        "[Always Active] does not allow 'dialog'; use an event trigger",
        this.peek()
      );
    }
    if (stmt.type === "MessageStatement") {
      throw new ParseError(
        "[Always Active] does not allow 'message'; use an event trigger",
        this.peek()
      );
    }
    if (stmt.type === "RollStatement" || stmt.roll) {
      throw new ParseError(
        "[Always Active] does not allow 'roll'; use an event trigger",
        this.peek()
      );
    }
    const okBonus = new Set([
      "power up", "power down",
      "dice max up", "dice max down",
      "dice amount up", "dice amount down",
      "range up", "range down",
    ]);
    for (const action of stmt.actions ?? []) {
      if (action.verb === "burst") {
        throw new ParseError(
          "[Always Active] does not allow 'burst'; use an event trigger",
          this.peek()
        );
      }
      if (action.verb === "proc") {
        throw new ParseError(
          "[Always Active] does not allow 'proc'; use an event trigger",
          this.peek()
        );
      }
      if (action.verb === "roll") {
        throw new ParseError(
          "[Always Active] does not allow 'roll'; use an event trigger",
          this.peek()
        );
      }
      if (action.verb === "dialog") {
        throw new ParseError(
          "[Always Active] does not allow 'dialog'; use an event trigger",
          this.peek()
        );
      }
      if (action.verb === "message") {
        throw new ParseError(
          "[Always Active] does not allow 'message'; use an event trigger",
          this.peek()
        );
      }
      if (okBonus.has(action.verb)) continue;
      if ((action.verb === "add" || action.verb === "remove") && action.noun === "resource") {
        if (!isAlwaysActiveResource(action.argument)) {
          throw new ParseError(
            `[Always Active] cannot use '${action.argument}' (use an event trigger)`,
            this.peek()
          );
        }
        if (action.lifetime) {
          throw new ParseError(
            "[Always Active] Reactions come back every turn, so 'this round' only works in event triggers",
            this.peek()
          );
        }
        continue;
      }
      if (action.verb === "set" && action.noun === "resource") {
        if (!isAlwaysActiveResource(action.argument)) {
          throw new ParseError(
            `[Always Active] cannot set '${action.argument}' (use an event trigger)`,
            this.peek()
          );
        }
        continue;
      }
      if (
        (action.verb === "set" || action.verb === "clear"
          || action.verb === "increase" || action.verb === "reduce")
        && action.noun === "flag"
      ) {
        throw new ParseError(
          "[Always Active] does not allow set/clear/increase/reduce flag; use an event trigger",
          this.peek()
        );
      }
      if (action.verb === "instant") continue;
      if (action.verb === "set" && action.noun === "resistance") continue;
      if (action.verb === "set" && action.noun === "diceFormula") continue;
      throw new ParseError(
        `[Always Active] does not allow '${action.verb}'`
        + (action.noun === "status" ? " (status stacks)" : "")
        + "; use combat triggers for statuses/damage. Only max resources, power, dice max, dice amount, set dice formula, and instant are allowed here",
        this.peek()
      );
    }
  }

  parseStatement() {
    const polarity = this._parsePolarityPrefix();

    let stmt;
    if (this.check("KEYWORD", "create")) {
      const next = this._peekOffset(1);
      if (next?.type === "KEYWORD" && next.value === "message") {
        stmt = this.parseMessageStatement();
      } else {
        stmt = this.parseDialogStatement();
      }
    }
    else if (this.check("KEYWORD", "message")) stmt = this.parseMessageStatement();
    else if (this.check("KEYWORD", "dialog")) stmt = this.parseDialogStatement();
    else if (this.check("KEYWORD", "roll")) stmt = this.parseRollStatement();
    else if (this.check("KEYWORD", "on") && this._peekOffset(1)?.type === "KEYWORD" && this._peekOffset(1)?.value === "roll") {
      stmt = this.parseOnRollStatement();
    }
    else if (this.check("KEYWORD", "burst")) stmt = this.parseNaturalStatement();
    else if (this.check("KEYWORD", "proc")) stmt = this.parseNaturalStatement();
    else if (this.check("KEYWORD", "pause")) stmt = this.parseNaturalStatement();
    else if (this.check("KEYWORD", "advantage") || this.check("KEYWORD", "disadvantage")) {
      stmt = this.parseNaturalStatement();
    }
    else if (this.check("KEYWORD", "let")) stmt = this.parseLetStatement();
    else if (this.check("IDENT", "for") && this._peekOffset(1)?.value === "each") stmt = this.parseForEachStatement();
    else if (this.check("VARIABLE")) {
      throw new ParseError(
        `Unexpected '$${this.peek().value}'. Use 'let $${this.peek().value} = …' to declare a variable`,
        this.peek()
      );
    }
    else if (this.check("KEYWORD", "spend"))   stmt = this.parseSpendStatement();
    else if (this.check("KEYWORD", "require")) stmt = this.parseRequireStatement();
    else if (this.checkAny("KEYWORD", ["gain", "lose", "inflict", "reduce", "increase", "halve", "double", "convert"])) {
      stmt = this.parseNaturalStatement();
    }
    else if (this.check("IDENT", "deal") || this.check("IDENT", "heal") || this.check("IDENT", "set") || this.check("IDENT", "clear") || this.check("IDENT", "instant")) stmt = this.parseNaturalStatement();
    else if (this._isBonusVerbAhead()) stmt = this.parseBonusVerbStatement();
    else if (this.check("KEYWORD", "range")) stmt = this.parseNaturalStatement();
    else stmt = this.parseDoStatement();

    stmt.polarity = polarity;
    return stmt;
  }

  parseMessageStatement() {
    if (this.check("KEYWORD", "create")) {
      this.consume("KEYWORD", "create");
      if (!this.check("KEYWORD", "message")) {
        throw new ParseError(
          `Expected 'message' after 'create', got '${this.peek().value}'`,
          this.peek()
        );
      }
    }
    this.consume("KEYWORD", "message");

    if (!this.check("STRING")) {
      throw new ParseError(`Expected message string, got '${this.peek().value}'`, this.peek());
    }
    const template = this.consume("STRING").value;
    if (!String(template).trim()) {
      throw new ParseError("Message text cannot be empty", this.peek());
    }

    let speaker = "self";
    if (this.check("KEYWORD", "on") || this.check("KEYWORD", "to")) {
      this.consume("KEYWORD");
      const tok = this.peek();
      if (!SINGLE_TARGETS.has(tok.value)) {
        throw new ParseError(
          `Expected message speaker (${SINGLE_TARGET_HINT}), got '${tok.value}'`,
          tok
        );
      }
      speaker = this.consume("KEYWORD").value;
    }

    this.consumeStatementEnd();
    return { type: "MessageStatement", template, speaker, polarity: null };
  }

  parseLetStatement() {
    this.consume("KEYWORD", "let");
    if (!this.check("VARIABLE")) {
      throw new ParseError(`Expected $variable after 'let', got '${this.peek().value}'`, this.peek());
    }
    const nameTok = this.consume("VARIABLE");
    const name = nameTok.value;
    if (this.loopNames.includes(name)) {
      throw new ParseError(`'$${name}' is already used by the for each around it`, nameTok);
    }
    if (!this.check("ASSIGN")) {
      throw new ParseError(`Expected '=' after 'let $${name}', got '${this.peek().value}'`, this.peek());
    }
    this.consume("ASSIGN");
    if (this.check("KEYWORD") && MULTI_TARGETS.has(this.peek().value)) {
      const list = this._parseOptionalSetFilters(this.consume("KEYWORD").value);
      if (!STATEMENT_END_TOKENS.has(this.tokens[this.pos]?.type)) {
        throw new ParseError("A list can't be used in math. Use (count of …) for a number", this.peek());
      }
      this.consumeStatementEnd();
      return { type: "LetStatement", name, list, polarity: null };
    }
    const expr = this._parseMainExpr();
    this.consumeStatementEnd();
    return { type: "LetStatement", name, expr, polarity: null };
  }

  parseForEachStatement() {
    this.consume("IDENT", "for");
    this.consume("IDENT", "each");
    const list = this._parseListRef("for each");
    this.consume("KEYWORD", "as");
    if (!this.check("VARIABLE")) {
      throw new ParseError(`Expected $name after 'as', got '${this.peek().value}'`, this.peek());
    }
    const nameTok = this.consume("VARIABLE");
    const name = nameTok.value;
    if (this.loopNames.includes(name)) {
      throw new ParseError(`'$${name}' is already used by a for each around this one`, nameTok);
    }
    if (!this.check("COLON")) {
      throw new ParseError(`Expected ':' after 'as $${name}', got '${this.peek().value}'`, this.peek());
    }
    this.consume("COLON");
    this.loopNames.push(name);
    const body = this.check("LBRACE") ? this.parseStatementGroup() : this.parseStatement();
    this.loopNames.pop();
    if (body.type === "LetStatement") {
      throw new ParseError("'let' can't be the body of a for each", this.peek());
    }
    return { type: "ForEachStatement", list, name, body, polarity: null };
  }

  parseStatementGroup() {
    const open = this.consume("LBRACE");
    const statements = [];
    while (!this.check("RBRACE")) {
      if (this.check("EOF") || this.check("TRIGGER")) throw new ParseError("Missing '}' to close the '{'", open);
      statements.push(this.parseStatement());
    }
    this.consume("RBRACE");
    this.consumeStatementEnd();
    return { type: "StatementGroup", statements, polarity: null };
  }

  parseRollStatement() {
    this.consume("KEYWORD", "roll");
    if (!this.check("DICE")) {
      throw new ParseError(`Expected dice formula after 'roll', got '${this.peek().value}'`, this.peek());
    }
    const formula = this.consume("DICE").value;
    const { bind, tag } = this._parseOptionalRollBindAndTag();
    this.consumeStatementEnd();
    return { type: "RollStatement", formula, bind, tag, polarity: null };
  }

  _consumeRollTag() {
    this.consume("KEYWORD", "tagged");
    if (this.check("STRING")) return this.consume("STRING").value;
    if (this.check("IDENT") || this.check("KEYWORD")) return this.advance().value;
    throw new ParseError(`Expected tag after 'tagged', got '${this.peek().value}'`, this.peek());
  }

  _parseOptionalRollBindAndTag() {
    let bind = null;
    let tag = null;
    for (;;) {
      if (bind == null && this.check("KEYWORD", "as")) {
        this.consume("KEYWORD", "as");
        if (!(this.check("IDENT") || this.check("KEYWORD"))) {
          throw new ParseError(`Expected bind name after 'roll … as', got '${this.peek().value}'`, this.peek());
        }
        bind = this.advance().value;
        continue;
      }
      if (tag == null && this.check("KEYWORD", "tagged")) {
        tag = this._consumeRollTag();
        continue;
      }
      break;
    }
    return { bind, tag };
  }

  parseOnRollHead() {
    this.consume("KEYWORD", "on");
    this.consume("KEYWORD", "roll");
    if (!this.check("DICE")) {
      throw new ParseError(`Expected dice formula after 'on roll', got '${this.peek().value}'`, this.peek());
    }
    const formula = this.consume("DICE").value;
    const operator = this.consume("OPERATOR").value;
    const rhs = this.parseCondRhs(operator);
    this.consume("KEYWORD", "then");
    return {
      roll: { formula, bind: null },
      condition: {
        type: "Condition",
        lhs: { type: "ACCESSOR", expr: { type: "Path", segments: ["roll"] } },
        operator,
        rhs,
      },
    };
  }

  parseOnRollStatement() {
    const parsed = this.parseOnRollHead();
    return this.parseThenBody([], parsed.roll, [parsed.condition]);
  }

  parseDialogStatement() {
    const parsed = this._parseDialogCore();
    this.consumeStatementEnd();
    return { type: "DialogStatement", ...parsed, polarity: null };
  }

  parseNaturalDialogAction() {
    const parsed = this._parseDialogCore();
    return {
      type: "Action",
      verb: "dialog",
      noun: null,
      argument: parsed.prompt,
      amount: null,
      per: null,
      target: null,
      audience: parsed.audience,
      choices: parsed.choices,
      pool: null,
      damageType: null,
    };
  }

  _parseDialogCore() {
    if (this.check("KEYWORD", "create")) {
      this.consume("KEYWORD", "create");
      if (!this.check("KEYWORD", "dialog")) {
        throw new ParseError(
          `Expected 'dialog' after 'create', got '${this.peek().value}'`,
          this.peek()
        );
      }
    }
    this.consume("KEYWORD", "dialog");

    if (!this.check("STRING")) {
      throw new ParseError(`Expected dialog prompt string, got '${this.peek().value}'`, this.peek());
    }
    const prompt = this.consume("STRING").value.trim();
    if (!prompt) {
      throw new ParseError("Dialog prompt cannot be empty", this.peek());
    }
    this.consume("COLON");

    const choices = [];
    const seen = new Set();
    while (true) {
      if (!(this.check("IDENT") || this.check("KEYWORD"))) {
        throw new ParseError(
          `Expected dialog answer id, got '${this.peek().value}'`,
          this.peek()
        );
      }
      const idTok = this.advance();
      const id = idTok.value;
      if (seen.has(id)) {
        throw new ParseError(`Duplicate dialog answer id '${id}'`, idTok);
      }
      seen.add(id);

      if (this.check("KEYWORD", "as")) this.consume("KEYWORD", "as");

      if (!this.check("STRING")) {
        throw new ParseError(
          `Expected label string after dialog answer id '${id}', got '${this.peek().value}'`,
          this.peek()
        );
      }
      const label = this.consume("STRING").value.trim();
      if (!label) {
        throw new ParseError(`Dialog answer '${id}' label cannot be empty`, this.peek());
      }
      choices.push({ id, label });

      if (!this.check("COMMA")) break;
      this.consume("COMMA");
    }

    if (choices.length < 2) {
      throw new ParseError(
        "Dialog requires at least two choices (id \"Label\", id \"Label\")",
        this.peek()
      );
    }

    let audience = null;
    if (this.check("KEYWORD", "on") || this.check("KEYWORD", "to")) {
      this.consume("KEYWORD");
      const tok = this.peek();
      if (!SINGLE_TARGETS.has(tok.value)) {
        throw new ParseError(
          `Expected dialog audience (${SINGLE_TARGET_HINT}), got '${tok.value}'`,
          tok
        );
      }
      audience = this.consume("KEYWORD").value;
    }

    return { prompt, audience, choices };
  }

  /** Optional `positive:` / `negative:` effect-template polarity. */
  _parsePolarityPrefix() {
    if (!this.checkAny("KEYWORD", ["positive", "negative"])) return null;
    if (this._peekOffset(1)?.type !== "COLON") return null;
    const polarity = this.consume("KEYWORD").value;
    this.consume("COLON");
    return polarity;
  }

  _parseOptionalAmount() {
    return this._parseAmountExpr({ required: false });
  }

  // Parse numbers, dice, N, accessors, or bare formulas.
  _parseAmountExpr({ required = false } = {}) {
    if (!this._isAmountAhead() && !this._isUnaryMinusAhead()) {
      if (required) {
        throw new ParseError(`Expected amount, got '${this.peek().value}'`, this.peek());
      }
      return null;
    }

    const expr = this._parseMainExpr();
    if (expr.type === "Num") return { type: "NUMBER", value: expr.value };
    if (expr.type === "Dice") return { type: "DICE", value: expr.formula };
    if (expr.type === "EffectN") return { type: "EFFECT_N" };
    if (expr.type === "Path" && expr.segments?.length === 1 && expr.segments[0] === "N") {
      return { type: "EFFECT_N" };
    }
    return { type: "ACCESSOR", expr };
  }

  _isUnaryMinusAhead() {
    const next = this._peekOffset(1);
    return this.check("MATHOP", "-") && (
      next?.type === "NUMBER"
      || next?.type === "DICE"
      || next?.type === "ACCESSOR"
      || next?.type === "VARIABLE"
      || (next?.type === "IDENT" && next.value === "N")
      || (next?.type === "IDENT" && this._isBareStatusAmountIdent(next.value))
    );
  }

  _parseMainExpr() {
    let node = this._parseMainTerm();
    while (this.check("MATHOP", "+") || this.check("MATHOP", "-")) {
      const op = this.advance().value;
      node = { type: "BinOp", op, left: node, right: this._parseMainTerm() };
    }
    return node;
  }

  _parseMainTerm() {
    let node = this._parseMainFactor();
    while (this.peek()?.type === "MATHOP" && MUL_OPS.has(this.peek().value)) {
      const op = this.peek().value;
      if (op === "%") {
        const next = this._peekOffset(1);
        if (!_canStartExprFactor(next)) {
          this.advance();
          node = { type: "Percent", expr: node };
          continue;
        }
      }
      this.advance();
      node = { type: "BinOp", op, left: node, right: this._parseMainFactor() };
    }
    return node;
  }

  _parseMainFactor() {
    if (this.check("MATHOP", "-")) {
      this.advance();
      return { type: "BinOp", op: "-", left: { type: "Num", value: 0 }, right: this._parseMainFactor() };
    }
    if (this.check("ACCESSOR")) {
      return parseAccessorExpression(this.consume("ACCESSOR").value);
    }
    if (this.check("VARIABLE")) {
      const name = this.consume("VARIABLE").value;
      return this.check("DOT") ? this._parsePathRest(`$${name}`) : { type: "Variable", name };
    }
    if (this.check("STRING")) {
      const name = this.consume("STRING").value;
      return { type: "Path", segments: ["self", "status", name] };
    }
    if (this.check("NUMBER")) {
      return { type: "Num", value: Number(this.consume("NUMBER").value) };
    }
    if (this.check("DICE")) {
      return { type: "Dice", formula: this.consume("DICE").value };
    }
    if (this.check("IDENT", "N") || this.check("KEYWORD", "N")) {
      this.advance();
      return { type: "EffectN" };
    }
    if (
      (this.check("KEYWORD") || this.check("IDENT"))
      && EXPR_PATH_ROOTS.has(this.peek().value)
      && this._peekOffset(1)?.type === "DOT"
    ) {
      return this._parsePathRest(this.advance().value);
    }
    // A bare status name reads its stack count on self.
    if (this.check("IDENT") && this._isBareStatusAmountIdent(this.peek().value)) {
      const name = this.consume("IDENT").value;
      return { type: "Path", segments: ["self", "status", name] };
    }
    throw new ParseError(`Unexpected token in amount: '${this.peek().value}'`, this.peek());
  }

  _parsePathRest(root) {
    const segments = [root];
    while (this.check("DOT")) {
      this.advance();
      if (this.check("STRING")) segments.push(this.consume("STRING").value);
      else if (this.check("IDENT")) segments.push(this.consume("IDENT").value);
      else if (this.check("KEYWORD")) segments.push(this.consume("KEYWORD").value);
      else throw new ParseError(`Expected path segment after '.', got '${this.peek().value}'`, this.peek());
    }
    return { type: "Path", segments };
  }

  /** Ident that can start an amount (not a pool noun like `hp`). */
  _isBareStatusAmountIdent(name) {
    if (!name || typeof name !== "string") return false;
    if (EXPR_PATH_ROOTS.has(name)) return false;
    if (isApplyPoolNoun(name) || isResourceNoun(name) || isReservedNoun(name)) return false;
    return true;
  }

  _isBonusVerbAhead() {
    const t0 = this.peek();
    const t1 = this._peekOffset(1);
    const t2 = this._peekOffset(2);
    if (!t0 || t0.type !== "KEYWORD") return false;
    if (t0.value === "power" && t1?.type === "KEYWORD" && (t1.value === "up" || t1.value === "down")) return true;
    if (t0.value === "dice" && t1?.type === "KEYWORD" && (t1.value === "max" || t1.value === "amount") &&
        t2?.type === "KEYWORD" && (t2.value === "up" || t2.value === "down")) return true;
    if (t0.value === "regen" && t1 && (t1.type === "KEYWORD" || t1.type === "IDENT") && isRegenNoun(t1.value))
      return true;
    return false;
  }

  /**
   * Parses a bare bonus verb statement (no leading 'do', no 'if'):
   *   power up attack 2;
   *   regen hp 5;
   * Wraps it in a standard Statement with condition:null.
   */
  parseBonusVerbStatement() {
    const action = this.parseSingleAction();
    this.consumeStatementEnd();
    return { type: "Statement", condition: null, actions: [action], polarity: null };
  }

  // ── Standard if/do ────────────────────────────────────────────────────────
  parseDoStatement() {
    let condition = null;
    if (this.check("KEYWORD", "if")) condition = this.parseCondition();
    const actions = this.parseActionChain();
    this.consumeStatementEnd();
    return { type: "Statement", condition, actions, polarity: null };
  }

  parseCondition() {
    this.consume("KEYWORD", "if");
    const conditions = [this.parseConditionBody()];
    while (this.check("KEYWORD", "and")) {
      this.consume("KEYWORD", "and");
      conditions.push(this.parseConditionBody());
    }
    return packConditions(conditions);
  }

  parseConditionBody() {
    const lhs = this.parseCondLhs();
    const operator = this.consume("OPERATOR").value;
    const rhsTok = this.peek();
    const rhs = this.parseCondRhs(operator);
    this._checkActionKindValue(lhs, rhs, rhsTok);
    return { type: "Condition", lhs, operator, rhs };
  }

  _checkActionKindValue(lhs, rhs, tok) {
    const path = lhs?.type === "ACCESSOR" && lhs.expr?.type === "Path" ? lhs.expr.segments : null;
    if (path?.length !== 2 || path[0] !== "action" || path[1] !== "kind" || rhs?.type !== "IDENT") return;
    if (ACTION_KIND_IDS.has(rhs.value)) return;
    const loose = String(rhs.value).replace(/[\s_-]/g, "").toLowerCase();
    const meant = [...ACTION_KIND_IDS].find((id) => id.toLowerCase() === loose);
    throw new ParseError(
      meant ? `'${rhs.value}' isn't an action kind; it's written '${meant}'` : `'${rhs.value}' isn't an action kind`,
      tok
    );
  }

  parseCondLhs() {
    if (this.check("KEYWORD") && FLAG_KEYWORDS.has(this.peek().value)) return this.parseFlagExpr();
    if (this.check("VARIABLE")) return { type: "ACCESSOR", expr: this._parseMainFactor() };
    if (this.check("ACCESSOR")) {
      const raw = this.consume("ACCESSOR").value;
      return { type: "ACCESSOR", expr: parseAccessorExpression(raw) };
    }
    throw new ParseError(`Expected accessor, variable, or flag in condition LHS, got '${this.peek().value}'`, this.peek());
  }

  parseFlagExpr() {
    const flag = this.consume("KEYWORD").value;
    let statusName = null;
    if (flag === "hasStatus") statusName = this.parseStatusName();
    if (flag === "hasFlag") statusName = this._parseFlagKey({ allowBare: true });
    let flagTarget = "self";
    if (flag === "hasFlag") {
      if (this._isFlagHostAhead()) flagTarget = this._parseFlagHost();
    } else if (this.check("VARIABLE")) {
      flagTarget = `$${this.consume("VARIABLE").value}`;
    } else if (this.check("KEYWORD") && ALL_TARGETS.has(this.peek().value)) {
      flagTarget = this.consume("KEYWORD").value;
    }
    return { type: "FLAG", flag, statusName, target: flagTarget };
  }

  /** Boolean, amount, or ident depending on the compare op. */
  parseCondRhs(operator) {
    if (this.check("IDENT", "true") || this.check("IDENT", "false")) {
      return { type: "BOOLEAN", value: this.consume("IDENT").value === "true" };
    }
    if (this.check("VARIABLE") || (operator && NUMERIC_COMPARE_OPS.has(operator))) {
      return this._parseAmountExpr({ required: true });
    }
    if (this.check("ACCESSOR")) {
      return { type: "ACCESSOR", expr: parseAccessorExpression(this.consume("ACCESSOR").value) };
    }
    if (this.check("DICE"))   return { type: "DICE",   value: this.consume("DICE").value };
    if (this.check("NUMBER")) return { type: "NUMBER", value: Number(this.consume("NUMBER").value) };
    if (this.check("STRING") || this.check("IDENT")) {
      const name = this.parseStatusName();
      return { type: "IDENT", value: name };
    }
    throw new ParseError(`Expected value on RHS of condition, got '${this.peek().value}'`, this.peek());
  }

  // ── Action chain ──────────────────────────────────────────────────────────
  parseActionChain() {
    this.consume("KEYWORD", "do");
    if (this._looksLikeNaturalAction()) {
      return this.parseNaturalActionChain();
    }
    const actions = [this.parseSingleAction()];
    while (this.check("KEYWORD", "and")) {
      this.consume("KEYWORD", "and");
      actions.push(this.parseSingleAction());
    }
    return actions;
  }

  _looksLikeNaturalAction() {
    if (this.checkAny("KEYWORD", [
      "gain", "lose", "inflict", "reduce", "increase", "halve", "double", "convert",
      "burst", "proc", "pause", "advantage", "disadvantage", "power", "dice", "regen",
      "message", "dialog", "roll",
    ])) return true;
    if (
      this.check("KEYWORD", "create")
      && this._peekOffset(1)?.type === "KEYWORD"
      && (this._peekOffset(1).value === "message" || this._peekOffset(1).value === "dialog")
    ) {
      return true;
    }
    if (this.check("IDENT", "deal") || this.check("IDENT", "heal") || this.check("IDENT", "instant")) {
      return true;
    }
    if (this.check("IDENT", "clear")) {
      return this._isFlagWordTok(this._peekOffset(1));
    }
    if (this.check("IDENT", "set")) {
      const next = this._peekOffset(1);
      return !(next && (next.type === "IDENT" || next.type === "KEYWORD") && next.value === "stat");
    }
    return false;
  }

  /**
   * Parses a single action, handling multi-keyword verbs:
   *   power [up/down] / dice max [up/down] / dice amount [up/down] / range [up/down] / regen / <IDENT>
   *
   * Returns { type:"Action", verb, noun, argument, amount, per, target }
   */
  parseSingleAction() {
    let verb, noun;
    let dealPool = null;
    let dealDamageType = null;

    // ── Multi-keyword verb detection ────────────────────────────────────────
    const t0 = this.peek();
    const t1 = this._peekOffset(1);
    const t2 = this._peekOffset(2);

    if (t0?.type === "IDENT" && t0.value === "set" && this._looksLikeSetDiceFormula()) {
      return this._parseSetDiceFormulaAction();
    }
    if (t0?.type === "IDENT" && t0.value === "set" && this._isFlagWordTok(t1)) {
      return this.parseSetFlagAction();
    }
    if (t0?.type === "IDENT" && t0.value === "clear" && this._isFlagWordTok(t1)) {
      return this.parseClearFlagAction();
    }
    if (
      t0?.type === "KEYWORD"
      && (t0.value === "increase" || t0.value === "reduce")
      && this._isFlagWordTok(t1)
    ) {
      this.consume("KEYWORD", t0.value);
      return this._parseIncreaseReduceFlagTail(t0.value);
    }

    if (t0.type === "KEYWORD" && t0.value === "power") {
      if (t1.type === "KEYWORD" && t1.value === "up") {
        this.consume("KEYWORD", "power"); this.consume("KEYWORD", "up");
        verb = "power up";
      } else if (t1.type === "KEYWORD" && t1.value === "down") {
        this.consume("KEYWORD", "power"); this.consume("KEYWORD", "down");
        verb = "power down";
      } else {
        throw new ParseError(`Expected 'up' or 'down' after 'power', got '${t1.value}'`, t1);
      }
      noun = this._parseBonusNoun();

    } else if (t0?.type === "KEYWORD" && t0.value === "dice" &&
               t1?.type === "KEYWORD" && t1.value === "amount") {
      if (t2?.type === "KEYWORD" && t2.value === "up") {
        this.consume("KEYWORD", "dice"); this.consume("KEYWORD", "amount"); this.consume("KEYWORD", "up");
        verb = "dice amount up";
      } else if (t2?.type === "KEYWORD" && t2.value === "down") {
        this.consume("KEYWORD", "dice"); this.consume("KEYWORD", "amount"); this.consume("KEYWORD", "down");
        verb = "dice amount down";
      } else {
        throw new ParseError(`Expected 'up' or 'down' after 'dice amount', got '${t2?.value}'`, t2 ?? t1);
      }
      noun = this._parseBonusNoun();

    } else if (t0.type === "KEYWORD" && t0.value === "dice" &&
               t1.type === "KEYWORD" && t1.value === "max") {
      if (t2.type === "KEYWORD" && t2.value === "up") {
        this.consume("KEYWORD","dice"); this.consume("KEYWORD","max"); this.consume("KEYWORD","up");
        verb = "dice max up";
      } else if (t2.type === "KEYWORD" && t2.value === "down") {
        this.consume("KEYWORD","dice"); this.consume("KEYWORD","max"); this.consume("KEYWORD","down");
        verb = "dice max down";
      } else {
        throw new ParseError(`Expected 'up' or 'down' after 'dice max', got '${t2.value}'`, t2);
      }
      noun = this._parseBonusNoun();

    } else if (t0.type === "KEYWORD" && t0.value === "range") {
      if (t1.type === "KEYWORD" && t1.value === "up") {
        this.consume("KEYWORD", "range"); this.consume("KEYWORD", "up");
        verb = "range up";
      } else if (t1.type === "KEYWORD" && t1.value === "down") {
        this.consume("KEYWORD", "range"); this.consume("KEYWORD", "down");
        verb = "range down";
      } else {
        throw new ParseError(`Expected 'up' or 'down' after 'range', got '${t1.value}'`, t1);
      }
      noun = "range";

    } else if (t0.type === "KEYWORD" && t0.value === "regen") {
      this.consume("KEYWORD", "regen");
      verb = "regen";
      noun = this._parseRegenNoun();

    } else {
      // Standard single-word verb (IDENT)
      verb = this.consume("IDENT").value;
      if (verb === "deal" || verb === "heal") {
        ({ noun, pool: dealPool, damageType: dealDamageType } = this._parseDealHealTail(verb));
      } else {
        noun = this.consume("IDENT").value;
      }
    }

    // Optional status/resource name argument (only for standard verbs)
    let argument = null;
    let pool = dealPool ?? null;
    if (!["power up","power down","dice max up","dice max down","dice amount up","dice amount down","range up","range down","regen","deal","heal"].includes(verb)) {
      if (noun === "resource") argument = this.parseStatusName();
      else if (this.isStatusNameToken()) argument = this.parseStatusName();
    }

    let amount = this._parseOptionalAmount();

    // Optional per
    let per = null;
    if (this.check("KEYWORD", "per")) {
      per = this._parseOptionalPerAmount();
    }

    let resistanceTiming = null;
    if (verb === "deal") {
      resistanceTiming = this._parseOptionalResistanceTiming("after");
    }

    let target = null;
    if (this.check("KEYWORD", "on") || this.check("KEYWORD", "to")) {
      target = this._parseOptionalOnOrToTarget();
    }

    return {
      type: "Action",
      verb,
      noun,
      argument,
      amount,
      per,
      target,
      pool,
      damageType: dealDamageType ?? null,
      ...(resistanceTiming ? { resistanceTiming } : {}),
    };
  }

  /** Optional `per (...)` scaling. */
  _parseOptionalPerAmount() {
    if (!this.check("KEYWORD", "per")) return null;
    this.consume("KEYWORD", "per");

    let multiplier = null;
    if (this.check("NUMBER")) {
      const next = this._peekOffset(1);
      if (
        next?.type === "ACCESSOR"
        || (next?.type === "IDENT" && this._isBareStatusAmountIdent(next.value))
        || (
          (next?.type === "KEYWORD" || next?.type === "IDENT")
          && EXPR_PATH_ROOTS.has(next.value)
          && this._peekOffset(2)?.type === "DOT"
        )
      ) {
        multiplier = { type: "NUMBER", value: Number(this.consume("NUMBER").value) };
      }
    }

    if (this.check("ACCESSOR")) {
      const path = parseAccessorExpression(this.consume("ACCESSOR").value);
      if (path?.type === "Path") {
        return {
          type: "MULTIPLIEDPATH",
          multiplier: multiplier ?? { type: "NUMBER", value: 1 },
          path,
        };
      }
      return {
        type: "ACCESSOR",
        expr: multiplier
          ? { type: "BinOp", op: "*", left: { type: "Num", value: multiplier.value }, right: path }
          : path,
      };
    }

    if (this.check("IDENT") && this._isBareStatusAmountIdent(this.peek().value)) {
      const name = this.consume("IDENT").value;
      return {
        type: "MULTIPLIEDPATH",
        multiplier: multiplier ?? { type: "NUMBER", value: 1 },
        path: { type: "Path", segments: ["self", "status", name] },
      };
    }

    const amount = this._parseAmountExpr({ required: true });
    if (amount.type === "ACCESSOR" && amount.expr?.type === "Path") {
      return {
        type: "MULTIPLIEDPATH",
        multiplier: multiplier ?? { type: "NUMBER", value: 1 },
        path: amount.expr,
      };
    }
    if (multiplier) {
      const right = amount.type === "ACCESSOR"
        ? amount.expr
        : amount.type === "NUMBER"
          ? { type: "Num", value: amount.value }
          : amount.type === "EFFECT_N"
            ? { type: "EffectN" }
            : amount;
      return {
        type: "ACCESSOR",
        expr: { type: "BinOp", op: "*", left: { type: "Num", value: multiplier.value }, right },
      };
    }
    return amount;
  }

  _packPools(pools) {
    if (!pools.length) return null;
    return pools.length === 1 ? pools[0] : pools;
  }

  // Only consume `and` when another pool follows it. Otherwise it starts the next action.
  _parseAdditionalPools(pools) {
    while (this.check("KEYWORD", "and")) {
      const next = this._peekOffset(1);
      if (!next || (next.type !== "IDENT" && next.type !== "KEYWORD") || !isApplyPoolNoun(next.value)) break;
      this.consume("KEYWORD", "and");
      pools.push(resolveApplyPool(this.advance().value));
    }
  }

  // Damage type and pool may appear in either order.
  _parseDealTypeAndPool() {
    const pools = [];
    let damageType = null;
    for (let n = 0; n < 8; n++) {
      const tok = this.peek();
      if (!tok) break;
      if (tok.type === "STRING") {
        if (damageType) break;
        damageType = this.consume("STRING").value;
        continue;
      }
      if (tok.type !== "IDENT" && tok.type !== "KEYWORD") break;
      if (tok.value === "damage") break;
      // The pool helper already consumed `and <pool>`. So we can leave action chains alone.
      if (ALL_TARGETS.has(tok.value) || tok.value === "on" || tok.value === "to" || tok.value === "and") break;

      if (isApplyPoolNoun(tok.value)) {
        if (pools.length) break;
        pools.push(resolveApplyPool(tok.value));
        this.advance();
        this._parseAdditionalPools(pools);
        continue;
      }

      if (damageType) break;
      damageType = tok.value;
      this.advance();
    }
    return { pool: this._packPools(pools), damageType };
  }

  _consumeDamageNoun(after) {
    const token = this.peek();
    if (!["IDENT", "KEYWORD"].includes(token.type) || token.value !== "damage") {
      throw new ParseError(`Expected 'damage' after ${after}, got '${token.value}'`, token);
    }
    this.advance();
  }

  _consumeDamageOrHealNoun(after) {
    const token = this.peek();
    if (["IDENT", "KEYWORD"].includes(token.type) && token.value === "heal") {
      this.advance();
      return "heal";
    }
    this._consumeDamageNoun(after);
    return "damage";
  }

  _parseDealHealTail(verb) {
    let pool = null;
    let damageType = null;
    if (verb === "deal") {
      ({ pool, damageType } = this._parseDealTypeAndPool());
    } else {
      pool = this._parseOptionalHealPool();
    }

    // Heal may omit "damage" when the amount comes next.
    if (verb === "heal" && (this.check("NUMBER") || this.check("DICE") || this.check("ACCESSOR"))) {
      return { noun: "damage", pool, damageType: null };
    }

    this._consumeDamageNoun(`'${verb}'`);
    return { noun: "damage", pool, damageType };
  }

  /** Parses the noun for power up/down and dice max up/down: attack|block|evade|defense|damage */
  _parseBonusNoun() {
    const tok = this.peek();
    if ((tok.type === "IDENT" || tok.type === "KEYWORD") && isBonusNoun(tok.value)) {
      this.advance();
      return lookupNoun(tok.value).id;
    }
    throw new ParseError(`Expected bonus noun (attack/block/evade/defense/damage) after verb, got '${tok.value}'`, tok);
  }

  /** Parses the noun for regen: hp|st */
  _parseRegenNoun() {
    const tok = this.peek();
    if ((tok.type === "IDENT" || tok.type === "KEYWORD") && isRegenNoun(tok.value)) {
      this.advance();
      return lookupNoun(tok.value).id;
    }
    throw new ParseError(`Expected a regen noun after 'regen', got '${tok.value}'`, tok);
  }

  // ── Natural language ──────────────────────────────────────────────────────
  parseNaturalStatement() {
    const actions = this.parseNaturalActionChain();
    this.consumeStatementEnd();
    return { type: "Statement", condition: null, actions, polarity: null };
  }

  parseRequireStatement() {
    const pre = this.parseRequireConditionList();
    this.consume("KEYWORD", "then");
    return this.parseThenBody(pre, null, []);
  }

  parseThenBody(preConditions, roll, postConditions) {
    const pre = preConditions ?? [];
    const post = postConditions ?? [];

    if (this.check("KEYWORD", "require")) {
      const more = this.parseRequireConditionList();
      this.consume("KEYWORD", "then");
      if (roll) return this.parseThenBody(pre, roll, [...post, ...more]);
      return this.parseThenBody([...pre, ...more], roll, post);
    }

    if (this.check("KEYWORD", "on") && this._peekOffset(1)?.type === "KEYWORD" && this._peekOffset(1)?.value === "roll") {
      if (roll) {
        throw new ParseError("Only one 'on roll' is allowed per statement", this.peek());
      }
      const parsed = this.parseOnRollHead();
      return this.parseThenBody(pre, parsed.roll, [...post, parsed.condition]);
    }

    // I add a bit of desugaring here for spend.
    if (this.check("KEYWORD", "spend")) {
      const spend = this.parseSpendBody();
      this.consumeStatementEnd();
      if (spend.reactionSpend) {
        const stmt = {
          type: "Statement",
          condition: packConditions(pre),
          reactionSpend: spend.reactionSpend,
          actions: spend.actions,
          polarity: null,
        };
        if (roll) stmt.roll = roll;
        const packedPost = packConditions(post);
        if (packedPost) stmt.postCondition = packedPost;
        return stmt;
      }
      const spendPre = roll ? pre : [...pre, spend.condition];
      const spendPost = roll ? [...post, spend.condition] : post;
      const stmt = {
        type: "Statement",
        condition: packConditions(spendPre),
        actions: spend.actions,
        polarity: null,
      };
      if (roll) stmt.roll = roll;
      const packedPost = packConditions(spendPost);
      if (packedPost) stmt.postCondition = packedPost;
      return stmt;
    }

    const stmt = this.check("LBRACE")
      ? { ...this.parseStatementGroup(), condition: packConditions(pre) }
      : { type: "Statement", condition: packConditions(pre), actions: this.parseNaturalActionChain(), polarity: null };
    if (stmt.type === "Statement") this.consumeStatementEnd();
    if (roll) stmt.roll = roll;
    const packedPost = packConditions(post);
    if (packedPost) stmt.postCondition = packedPost;
    return stmt;
  }

  parseRequireConditionList() {
    const conditions = [];
    this.consume("KEYWORD", "require");
    conditions.push(this.parseRequireConditionCore());
    while (this.check("KEYWORD", "and")) {
      this.consume("KEYWORD", "and");
      if (this.check("KEYWORD", "require")) this.consume("KEYWORD", "require");
      conditions.push(this.parseRequireConditionCore());
    }
    return conditions;
  }

  parseRequireConditionCore() {
    let lhs, operator, rhs;

    if (this.check("KEYWORD", "the") && this._peekOffset(1)?.type === "KEYWORD" && this._peekOffset(1)?.value === "roll") {
      this.consume("KEYWORD", "the");
      this.consume("KEYWORD", "roll");
      lhs = { type: "ACCESSOR", expr: { type: "Path", segments: ["roll"] } };
      operator = this.consume("OPERATOR").value;
      rhs = this.parseCondRhs(operator);
    } else if (this.check("IDENT", "damage") || (this.check("KEYWORD") && this.peek().value === "damage")) {
      this.advance();
      this.consume("KEYWORD", "from");
      const next = this.peek();
      if (next?.type === "IDENT" && /^attacks?$/i.test(next.value)) {
        this.advance();
        lhs = { type: "ACCESSOR", expr: { type: "Path", segments: ["damage", "attack"] } };
        operator = "==";
        rhs = { type: "NUMBER", value: 1 };
      } else {
        const statusName = this.parseStatusName();
        lhs = { type: "ACCESSOR", expr: { type: "Path", segments: ["damage", "source"] } };
        operator = "==";
        rhs = { type: "IDENT", value: statusName };
      }
    } else if (this.check("NUMBER")) {
      const amount = this.consume("NUMBER").value;
      const tok = this.peek();
      if (tok.type !== "VARIABLE" && !ALL_TARGETS.has(tok.value)) throw new ParseError(`Expected target in 'require', got '${tok.value}'`, tok);
      const tgt = tok.type === "VARIABLE" ? `$${this.advance().value}` : this.consume("KEYWORD").value;
      const sName = this.parseStatusName();
      lhs = { type: "ACCESSOR", expr: { type: "Path", segments: [tgt, "status", sName] } };
      operator = ">=";
      rhs = { type: "NUMBER", value: Number(amount) };
    } else if (
      this.check("ACCESSOR")
      || this.check("VARIABLE")
      || (this.check("KEYWORD") && FLAG_KEYWORDS.has(this.peek().value))
    ) {
      return this.parseConditionBody();
    } else {
      throw new ParseError(`Expected accessor, variable, flag, 'the roll', 'damage from', or amount after 'require', got '${this.peek().value}'`, this.peek());
    }

    return { type: "Condition", lhs, operator, rhs };
  }

  parseNaturalActionChain() {
    const actions = [this.parseNaturalAction()];
    while (this.check("KEYWORD", "and")) {
      this.consume("KEYWORD", "and");
      actions.push(this.parseNaturalAction());
    }
    return actions;
  }

  // Accept amount-first and noun-first forms, such as "deal 5 hp damage".
  parseNaturalDealAction() {
    return this._parseNaturalDealOrHealAction("deal");
  }

  parseNaturalHealAction() {
    return this._parseNaturalDealOrHealAction("heal");
  }

  _parseNaturalDealOrHealAction(verb) {
    this.consume("IDENT", verb);

    let pool = null;
    let damageType = null;
    let amount;

    if (this._isAmountAhead()) {
      amount = this._parseOptionalAmount();
      if (verb === "deal") {
        ({ pool, damageType } = this._parseDealTypeAndPool());
        this._consumeDamageNoun("deal amount");
      } else {
        pool = this._parseOptionalHealPool();
        if (this.check("IDENT", "damage") || (this.check("KEYWORD") && this.peek().value === "damage")) {
          this.advance();
        }
      }
    } else if (verb === "deal") {
      ({ pool, damageType } = this._parseDealTypeAndPool());
      this._consumeDamageNoun("'deal'");
      amount = this._parseOptionalAmount();
      if (!amount) {
        throw new ParseError(`Expected amount after 'deal … damage', got '${this.peek().value}'`, this.peek());
      }
    } else {
      pool = this._parseOptionalHealPool();
      if (this.check("IDENT", "damage") || (this.check("KEYWORD") && this.peek().value === "damage")) {
        this.advance();
      }
      amount = this._parseOptionalAmount();
      if (!amount) {
        throw new ParseError(`Expected amount after 'heal', got '${this.peek().value}'`, this.peek());
      }
    }

    let target = verb === "heal" ? "self" : "target";
    const per = this._parseOptionalPerAmount();
    const resistanceTiming = verb === "deal"
      ? this._parseOptionalResistanceTiming("after")
      : null;
    const explicitTarget = this._parseOptionalOnOrToTarget();
    if (explicitTarget) target = explicitTarget;

    return {
      type: "Action",
      verb,
      noun: "damage",
      argument: null,
      amount,
      per,
      target,
      pool,
      damageType,
      ...(resistanceTiming ? { resistanceTiming } : {}),
    };
  }

  _parseOptionalHealPool() {
    const tok = this.peek();
    if ((tok.type === "IDENT" || tok.type === "KEYWORD") && isApplyPoolNoun(tok.value)) {
      const pools = [resolveApplyPool(tok.value)];
      this.advance();
      this._parseAdditionalPools(pools);
      return this._packPools(pools);
    }
    return null;
  }

  parseNaturalSetAction() {
    if (this._looksLikeSetDiceFormula()) return this._parseSetDiceFormulaAction();
    this.consume("IDENT", "set");

    if (this._isFlagWord()) {
      return this._parseSetFlagTail();
    }

    if (this._isSetResistanceAhead()) {
      return this._parseSetResistanceTail();
    }

    let amount;
    let nounHit;
    let isPool = false;
    let statusName = null;

    if (this._isNumericAmountAhead()) {
      amount = this._parseAmountExpr({ required: true });
      const nameTok = this.peek();
      if ((nameTok.type === "IDENT" || nameTok.type === "KEYWORD") && isApplyPoolNoun(nameTok.value)) {
        if (!nounAllowsOp(nameTok.value, "set")) {
          throw new ParseError(`'set' is not allowed on '${nameTok.value}'`, nameTok);
        }
        isPool = true;
        nounHit = lookupNoun(nameTok.value);
        this.advance();
      } else if ((nameTok.type === "IDENT" || nameTok.type === "KEYWORD") && isResourceNoun(nameTok.value)) {
        nounHit = this._parseSetResourceNoun();
      } else {
        statusName = this.parseStatusName();
      }
    } else {
      const nameTok = this.peek();
      if ((nameTok.type === "IDENT" || nameTok.type === "KEYWORD") && isApplyPoolNoun(nameTok.value)) {
        if (!nounAllowsOp(nameTok.value, "set")) {
          throw new ParseError(`'set' is not allowed on '${nameTok.value}'`, nameTok);
        }
        isPool = true;
        nounHit = lookupNoun(nameTok.value);
        this.advance();
        this.consume("KEYWORD", "to");
        amount = this._parseSetAmountOrMax({ allowMax: true });
      } else if ((nameTok.type === "IDENT" || nameTok.type === "KEYWORD") && isResourceNoun(nameTok.value)) {
        nounHit = this._parseSetResourceNoun();
        this.consume("KEYWORD", "to");
        amount = this._parseSetAmountOrMax({ allowMax: false });
      } else {
        statusName = this.parseStatusName();
        this.consume("KEYWORD", "to");
        amount = this._parseAmountExpr({ required: true });
      }
    }

    if (statusName != null) {
      return {
        type: "Action",
        verb: "set",
        noun: "status",
        argument: statusName,
        amount,
        per: null,
        target: this._parseOptionalOnOrToTarget() ?? "self",
        pool: null,
      };
    }

    return {
      type: "Action",
      verb: "set",
      noun: isPool ? "pool" : "resource",
      argument: nounHit.id,
      amount,
      per: null,
      target: this._parseOptionalOnOrToTarget() ?? "self",
      pool: isPool ? nounHit.id : null,
    };
  }

  /** `max` reads the current pool maximum. */
  _parseSetAmountOrMax({ allowMax = false } = {}) {
    if (allowMax && this.check("KEYWORD", "max")) {
      this.advance();
      return { type: "POOL_MAX" };
    }
    return this._parseAmountExpr({ required: true });
  }

  /**
   * Null if the token isn't a damage type at all. A damage type outfits don't
   * resist (like force) throws a parse error instead.
   */
  _resistanceDamageType(token) {
    if (!token || (token.type !== "IDENT" && token.type !== "KEYWORD")) return null;
    const named = normalizeDamageType(token.value);
    if (!named) return null;
    if (!RESISTANCE_DAMAGE_TYPES.includes(named)) {
      throw new ParseError(`'${token.value}' is not a resistance damage type`, token);
    }
    return named;
  }

  _isSetResistanceAhead() {
    const t0 = this.peek();
    if (!t0 || (t0.type !== "IDENT" && t0.type !== "KEYWORD")) return false;
    if (isResistanceNoun(t0.value)) return true;
    if (normalizeDamageType(t0.value)) return true;
    const pool = String(t0.value).toLowerCase();
    if (pool === "hp" || pool === "st") {
      const t1 = this._peekOffset(1);
      return !!(t1 && (t1.type === "IDENT" || t1.type === "KEYWORD") && (
        isResistanceNoun(t1.value) || normalizeDamageType(t1.value)
      ));
    }
    return false;
  }

  _parseSetResistanceTail() {
    let damageTypes = null;
    let pools = null;

    const first = this.peek();
    const firstType = this._resistanceDamageType(first);
    if (firstType) {
      damageTypes = [firstType];
      this.advance();
    } else if (String(first.value).toLowerCase() === "hp" || String(first.value).toLowerCase() === "st") {
      pools = [String(first.value).toLowerCase()];
      this.advance();
    }

    const second = this.peek();
    if (second && (second.type === "IDENT" || second.type === "KEYWORD")) {
      const secondType = !damageTypes ? this._resistanceDamageType(second) : null;
      if (secondType) {
        damageTypes = [secondType];
        this.advance();
      } else if (!pools && (String(second.value).toLowerCase() === "hp" || String(second.value).toLowerCase() === "st")) {
        pools = [String(second.value).toLowerCase()];
        this.advance();
      }
    }

    const resistTok = this.peek();
    if (!resistTok || (resistTok.type !== "IDENT" && resistTok.type !== "KEYWORD") || !isResistanceNoun(resistTok.value)) {
      throw new ParseError(
        `Expected 'resistance(s)' in set resistance, got '${resistTok?.value}'`,
        resistTok ?? this.peek()
      );
    }
    this.advance();

    this.consume("KEYWORD", "to");

    const levelTok = this.peek();
    if (!levelTok || (levelTok.type !== "IDENT" && levelTok.type !== "KEYWORD")) {
      throw new ParseError(`Expected resistance level after 'to', got '${levelTok?.value}'`, levelTok ?? this.peek());
    }
    const level = normalizeResistanceLevel(levelTok.value);
    if (!level) {
      throw new ParseError(
        `Unknown resistance level '${levelTok.value}' (fatal/weak/normal/endured/ineffective/immune)`,
        levelTok
      );
    }
    this.advance();

    const map = buildResistanceOverrideMap({
      pools: pools ?? ["hp", "st"],
      damageTypes: damageTypes ?? [...RESISTANCE_DAMAGE_TYPES],
      level,
    });
    if (!map) {
      throw new ParseError("Invalid resistance set (need level and at least one pool/type)", this.peek());
    }

    return {
      type: "Action",
      verb: "set",
      noun: "resistance",
      argument: level,
      amount: null,
      per: null,
      target: this._parseOptionalOnOrToTarget() ?? "self",
      pool: null,
      resistanceOverrides: map,
    };
  }

  _parseSetResourceNoun() {
    const nameTok = this.peek();
    if ((nameTok.type !== "IDENT" && nameTok.type !== "KEYWORD") || !isResourceNoun(nameTok.value)) {
      throw new ParseError(
        `Expected resource, pool, or status for 'set' (hp/st/sp/light, tempHp, maxHp, Critical, …), got '${nameTok.value}'`,
        nameTok
      );
    }
    if (!nounAllowsOp(nameTok.value, "set")) {
      throw new ParseError(`'set' is not allowed on '${nameTok.value}'`, nameTok);
    }
    const resourceHit = lookupNoun(nameTok.value);
    this.advance();
    return resourceHit;
  }

  parseNaturalConvertAction() {
    this.consume("KEYWORD", "convert");

    let amount = null;
    let setAmount = false;
    if (this._isAmountAhead() || this._isUnaryMinusAhead()) {
      amount = this._parseAmountExpr({ required: true });
      setAmount = true;
    }

    const noun = this._consumeDamageOrHealNoun("'convert'");

    this.consume("KEYWORD", "to");

    let convertKind;
    let convertTo;
    if (noun === "heal") {
      const destTok = this.peek();
      if (destTok.type !== "IDENT" && destTok.type !== "KEYWORD") {
        throw new ParseError(`Expected pool after 'convert heal to', got '${destTok.value}'`, destTok);
      }
      const poolKey = String(destTok.value).toLowerCase();
      if (!isApplyPoolNoun(poolKey)) {
        throw new ParseError(`Expected pool after 'convert heal to', got '${destTok.value}'`, destTok);
      }
      convertKind = "pool";
      const pools = [resolveApplyPool(poolKey)];
      this.advance();
      this._parseAdditionalPools(pools);
      convertTo = this._packPools(pools);
    } else if (this.check("STRING")) {
      convertKind = "damageType";
      convertTo = this.consume("STRING").value;
    } else {
      const destTok = this.peek();
      if (destTok.type !== "IDENT" && destTok.type !== "KEYWORD") {
        throw new ParseError(`Expected pool or damage type after 'convert … to', got '${destTok.value}'`, destTok);
      }
      const raw = destTok.value;
      const poolKey = String(raw).toLowerCase();
      if (isApplyPoolNoun(poolKey)) {
        convertKind = "pool";
        const pools = [resolveApplyPool(poolKey)];
        this.advance();
        this._parseAdditionalPools(pools);
        convertTo = this._packPools(pools);
      } else {
        convertKind = "damageType";
        convertTo = raw;
        this.advance();
      }
    }

    return {
      type: "Action",
      verb: "convert",
      noun,
      argument: null,
      amount,
      setAmount,
      convertKind,
      convertTo,
      per: null,
      target: null,
      pool: null,
    };
  }

  parseNaturalBurstAction() {
    this.consume("KEYWORD", "burst");
    const statusName = this.parseStatusName();
    const target = this._parseOptionalOnOrToTarget() ?? "self";
    return {
      type: "Action",
      verb: "burst",
      noun: "status",
      argument: statusName,
      amount: null,
      per: null,
      target,
      pool: null,
      damageType: null,
    };
  }

  parseNaturalProcAction() {
    this.consume("KEYWORD", "proc");
    const rawName = this.parseStatusName();
    if (isReservedProcName(rawName)) {
      throw new ParseError(
        `'proc ${rawName}' is reserved; use a lifecycle trigger or pick another name`,
        this.peek()
      );
    }
    const procName = canonicalizeProcName(rawName);
    const target = this._parseOptionalOnOrToTarget() ?? "self";
    const procTarget = this._parseOptionalProcTarget();
    const binds = this._parseOptionalProcWithBinds();
    return {
      type: "Action",
      verb: "proc",
      noun: "proc",
      argument: procName,
      amount: null,
      per: null,
      target,
      procTarget,
      pool: null,
      damageType: null,
      binds,
    };
  }

  parseNaturalInstantAction() {
    this.consume("IDENT", "instant");
    const names = [this.parseStatusName()];
    while (this.check("COMMA")) {
      this.consume("COMMA");
      this.skipNewlines();
      names.push(this.parseStatusName());
    }
    return {
      type: "Action",
      verb: "instant",
      noun: "status",
      argument: names,
      amount: null,
      per: null,
      target: null,
      pool: null,
    };
  }

  _parseOptionalProcWithBinds() {
    if (!this.check("KEYWORD", "with")) return [];
    this.consume("KEYWORD", "with");
    const binds = [];
    for (;;) {
      const amount = this._parseAmountExpr({ required: true });
      this.consume("KEYWORD", "as");
      if (!(this.check("IDENT") || this.check("KEYWORD"))) {
        throw new ParseError(`Expected bind name after 'as', got '${this.peek().value}'`, this.peek());
      }
      const name = this.advance().value;
      if (isReservedProcBindName(name)) {
        throw new ParseError(
          `'${name}' is reserved and cannot be a proc bind name`,
          this.peek()
        );
      }
      binds.push({ name, amount });
      if (!this.check("COMMA")) break;
      this.consume("COMMA");
    }
    if (!binds.length) {
      throw new ParseError("Expected at least one 'with <expr> as <Name>' bind", this.peek());
    }
    return binds;
  }

  parseNaturalMessageAction() {
    if (this.check("KEYWORD", "create")) {
      this.consume("KEYWORD", "create");
      if (!this.check("KEYWORD", "message")) {
        throw new ParseError(
          `Expected 'message' after 'create', got '${this.peek().value}'`,
          this.peek()
        );
      }
    }
    this.consume("KEYWORD", "message");
    if (!this.check("STRING")) {
      throw new ParseError(`Expected message string, got '${this.peek().value}'`, this.peek());
    }
    const template = this.consume("STRING").value;
    if (!String(template).trim()) {
      throw new ParseError("Message text cannot be empty", this.peek());
    }
    const target = this._parseOptionalOnOrToTarget() ?? "self";
    if (!SINGLE_TARGETS.has(target)) {
      throw new ParseError(
        `Expected message speaker (${SINGLE_TARGET_HINT}), got '${target.base ?? target}'`,
        this.peek()
      );
    }
    return {
      type: "Action",
      verb: "message",
      noun: null,
      argument: template,
      amount: null,
      per: null,
      target,
      pool: null,
      damageType: null,
    };
  }

  _isNumericAmountAhead() {
    return (this._isAmountAhead() && !this.check("STRING")) || this._isUnaryMinusAhead();
  }

  _isAmountAhead() {
    if (this.check("NUMBER") || this.check("DICE") || this.check("ACCESSOR") || this.check("VARIABLE")) return true;
    if (this.check("STRING")) return true;
    if (this.check("IDENT", "N") || this.check("KEYWORD", "N")) return true;
    if (
      (this.check("KEYWORD") || this.check("IDENT"))
      && EXPR_PATH_ROOTS.has(this.peek().value)
      && this._peekOffset(1)?.type === "DOT"
    ) {
      return true;
    }
    // deal Burn hp damage: status name as amount, not a pool noun
    if (this.check("IDENT") && this._isBareStatusAmountIdent(this.peek().value)) {
      const next = this._peekOffset(1);
      if (!next || next.type === "EOF" || next.type === "SEMICOLON" || next.type === "TRIGGER") {
        return true;
      }
      if (next.type === "MATHOP") return true;
      if (next.type === "KEYWORD" && (next.value === "before" || next.value === "after" || next.value === "and" || next.value === "then" || next.value === "do")) {
        return true;
      }
      if ((next.type === "IDENT" || next.type === "KEYWORD") && (next.value === "damage" || isApplyPoolNoun(next.value))) {
        return true;
      }
    }
    return false;
  }

  parseNaturalAction() {
    if (this.check("KEYWORD", "roll")) return this.parseNaturalRollAction();
    if (this.check("IDENT", "deal")) return this.parseNaturalDealAction();
    if (this.check("IDENT", "heal")) return this.parseNaturalHealAction();
    if (this.check("IDENT", "set")) return this.parseNaturalSetAction();
    if (this.check("IDENT", "clear")) return this.parseClearFlagAction();
    if (this.check("IDENT", "instant")) return this.parseNaturalInstantAction();
    if (this.check("KEYWORD", "convert")) return this.parseNaturalConvertAction();
    if (this.check("KEYWORD", "burst")) return this.parseNaturalBurstAction();
    if (this.check("KEYWORD", "proc")) return this.parseNaturalProcAction();
    if (this.check("KEYWORD", "pause")) return this.parseNaturalPauseAction();
    if (this.check("KEYWORD", "advantage") || this.check("KEYWORD", "disadvantage")) {
      return this.parseNaturalAdvantageAction();
    }
    if (this.check("KEYWORD", "create")) {
      const next = this._peekOffset(1);
      if (next?.type === "KEYWORD" && next.value === "message") {
        return this.parseNaturalMessageAction();
      }
      if (next?.type === "KEYWORD" && next.value === "dialog") {
        return this.parseNaturalDialogAction();
      }
      throw new ParseError(
        `Expected 'dialog' or 'message' after 'create', got '${next?.value ?? "end of script"}'`,
        next ?? this.peek()
      );
    }
    if (this.check("KEYWORD", "message")) return this.parseNaturalMessageAction();
    if (this.check("KEYWORD", "dialog")) return this.parseNaturalDialogAction();
    if (
      this.check("KEYWORD", "power")
      || this.check("KEYWORD", "dice")
      || this.check("KEYWORD", "regen")
      || this.check("KEYWORD", "range")
    ) {
      return this.parseSingleAction();
    }

    const verbTok = this.consume("KEYWORD");
    if (!["gain", "lose", "inflict", "reduce", "increase", "halve", "double"].includes(verbTok.value))
      throw new ParseError(`Expected 'gain', 'lose', 'inflict', 'reduce', 'increase', 'halve', 'double', 'convert', 'set', 'deal', 'heal', 'burst', 'proc', 'instant', 'pause', 'advantage', 'disadvantage', 'message', 'dialog', 'power', 'range', 'dice', 'regen', or 'roll', got '${verbTok.value}'`, verbTok);

    if (verbTok.value === "halve" || verbTok.value === "double") {
      return this._desugarStatusScaleAction(verbTok.value);
    }

    if (verbTok.value === "reduce" || verbTok.value === "increase") {
      if (this._isFlagWord()) {
        return this._parseIncreaseReduceFlagTail(verbTok.value);
      }
      if (this.check("KEYWORD", "roll")) {
        this.consume("KEYWORD", "roll");
        if (this.check("KEYWORD", "by")) this.consume("KEYWORD", "by");
        const amount = this._parseAmountExpr({ required: false }) ?? { type: "NUMBER", value: 1 };
        return {
          type: "Action",
          verb: verbTok.value,
          noun: "roll",
          argument: null,
          amount,
          per: null,
          target: null,
          pool: null,
        };
      }
      const pool = this._parseOptionalHealPool();
      const noun = this._consumeDamageOrHealNoun(`'${verbTok.value}'`);
      if (this.check("KEYWORD", "by")) this.consume("KEYWORD", "by");
      const amount = this._parseAmountExpr({ required: false }) ?? { type: "NUMBER", value: 1 };
      const resistanceTiming = this._parseOptionalResistanceTiming("before");
      if (noun === "heal" && resistanceTiming === "after") {
        throw new ParseError("'after resistances' cannot be used with heal", this.peek());
      }
      return {
        type: "Action",
        verb: verbTok.value,
        noun,
        argument: null,
        amount,
        per: null,
        target: null,
        pool,
        resistanceTiming: noun === "heal" ? "before" : resistanceTiming,
      };
    }

    if (
      (verbTok.value === "lose" || verbTok.value === "gain")
      && (this.check("KEYWORD", "half") || this.check("KEYWORD", "double"))
    ) {
      const scale = this.consume("KEYWORD").value;
      if (verbTok.value === "lose" && scale !== "half") {
        throw new ParseError(`Expected 'half' after 'lose', got '${scale}'`, this.peek());
      }
      if (verbTok.value === "gain" && scale !== "double") {
        throw new ParseError(`Expected 'double' after 'gain', got '${scale}'`, this.peek());
      }
      if (this.check("KEYWORD", "of")) this.consume("KEYWORD", "of");
      return this._desugarStatusScaleAction(verbTok.value === "lose" ? "halve" : "double");
    }

    if (verbTok.value === "lose" && this.check("KEYWORD", "all")) {
      this.consume("KEYWORD", "all");
      if (this.check("KEYWORD", "of")) this.consume("KEYWORD", "of");
      return this._desugarStatusClearAllAction();
    }

    const amountAhead = this._isNumericAmountAhead();
    let amount = amountAhead
      ? (this._parseOptionalAmount() ?? { type: "NUMBER", value: 1 })
      : { type: "NUMBER", value: 1 };

    const typedReaction = this._parseTypedReactionNoun(verbTok);
    if (typedReaction) {
      const tail = this._parseReactionGrantTail();
      return {
        type: "Action",
        verb: "add",
        noun: "resource",
        argument: "reaction",
        amount,
        per: tail.per,
        target: tail.target ?? "self",
        reactionKind: typedReaction.kind,
        lifetime: tail.lifetime,
      };
    }

    const nameTok = this.peek();
    const isResource = (nameTok.type === "IDENT" || nameTok.type === "KEYWORD") && isResourceNoun(nameTok.value);
    if (isResource) {
      const resourceHit = lookupNoun(nameTok.value);
      if (verbTok.value === "inflict")
        throw new ParseError(`'inflict' cannot target resource nouns like '${nameTok.value}'`, nameTok);
      if (!nounAllowsOp(nameTok.value, verbTok.value))
        throw new ParseError(`'${verbTok.value}' is not allowed on resource '${resourceHit.id}'`, verbTok);
      this.advance();

      if (resourceHit.id === "reaction" && verbTok.value === "gain") {
        const tail = this._parseReactionGrantTail();
        return {
          type: "Action",
          verb: "add",
          noun: "resource",
          argument: resourceHit.id,
          amount,
          per: tail.per,
          target: tail.target ?? "self",
          ...(tail.lifetime ? { reactionKind: "universal", lifetime: tail.lifetime } : {}),
        };
      }

      const tail = this._parseStatusOrResourceTail({ allowTiming: false });

      const verb = verbTok.value === "lose" ? "remove" : "add";
      return {
        type: "Action",
        verb,
        noun: "resource",
        argument: resourceHit.id,
        amount,
        per: tail.per,
        target: tail.target ?? "self",
      };
    }

    const statusName = this.parseStatusName();

    // inflict defaults to "target"; gain/lose default to "self"
    const defaultTarget = verbTok.value === "inflict" ? "target" : "self";
    const tail = this._parseStatusOrResourceTail();

    // Resolve verb → add/remove, baking in the default target
    const verb = verbTok.value === "lose" ? "remove" : "add";

    return {
      type: "Action",
      verb,
      noun: "status",
      argument: statusName,
      amount,
      per: tail.per,
      target: tail.target ?? defaultTarget,
      timing: tail.timing,
    };
  }

  _parseStatusOrResourceTail({ allowTiming = true } = {}) {
    let per = null;
    let timing = null;
    let target = null;

    for (;;) {
      if (!per) {
        const nextPer = this._parseOptionalPerAmount();
        if (nextPer) { per = nextPer; continue; }
      }
      if (allowTiming && !timing) {
        const nextTiming = this._parseOptionalTiming();
        if (nextTiming) { timing = nextTiming; continue; }
      }
      if (!target) {
        const nextTarget = this._parseOptionalOnOrToTarget();
        if (nextTarget) { target = nextTarget; continue; }
      }
      break;
    }

    return { per, timing, target };
  }

  /** Timing may appear before or after the target. */
  _parseOptionalTiming() {
    if (!this.check("KEYWORD", "next")) return null;
    this.consume("KEYWORD", "next");
    if (this.check("KEYWORD", "round")) {
      this.consume("KEYWORD", "round");
      return "round";
    }
    if (this.check("KEYWORD", "turn")) {
      this.consume("KEYWORD", "turn");
      return "turn";
    }
    throw new ParseError(`Expected 'round' or 'turn' after 'next', got '${this.peek().value}'`, this.peek());
  }

  _isWordTok(tok, word) {
    return !!tok && (tok.type === "IDENT" || tok.type === "KEYWORD") && String(tok.value).toLowerCase() === word;
  }

  _reactionNounAt(offset) {
    const tok = this._peekOffset(offset);
    return !!tok && (tok.type === "IDENT" || tok.type === "KEYWORD") && lookupNoun(tok.value)?.id === "reaction";
  }

  /** A Reaction kind at `offset` ("Opportunity Attack" is two words). */
  _peekReactionKind(offset = 0) {
    const tok = this._peekOffset(offset);
    if (this._isWordTok(tok, "opportunity") && this._isWordTok(this._peekOffset(offset + 1), "attack")) {
      return { kind: "opportunityAttack", length: 2 };
    }
    const word = tok && (tok.type === "IDENT" || tok.type === "KEYWORD") ? String(tok.value).toLowerCase() : null;
    return word && REACTION_KIND_WORDS.has(word) ? { kind: word, length: 1 } : null;
  }

  /** `<Kind> Reaction` after gain/lose/inflict. Only gain may name a kind. */
  _parseTypedReactionNoun(verbTok) {
    const first = this.peek();
    if ((this._isWordTok(first, "defensive") || this._isWordTok(first, "any")) && this._reactionNounAt(1)) {
      throw new ParseError(
        `'${first.value} Reaction' only works with 'spend'; '${verbTok.value}' takes one kind (Block, Evade, Counter, Opportunity Attack or Universal)`,
        first
      );
    }
    const kind = this._peekReactionKind();
    if (!kind) return null;
    if (this._isWordTok(this._peekOffset(kind.length), "or")) {
      throw new ParseError(`'${verbTok.value}' takes one Reaction kind; 'or' only works with 'spend'`, this._peekOffset(kind.length));
    }
    if (!this._reactionNounAt(kind.length)) return null;
    if (verbTok.value !== "gain") {
      throw new ParseError(`Only 'gain' can name a Reaction kind (like 'gain 1 Block Reaction'); '${verbTok.value}' takes any kind`, verbTok);
    }
    for (let i = 0; i <= kind.length; i++) this.advance();
    return kind;
  }

  _parseReactionGrantTail() {
    let per = null;
    let target = null;
    let lifetime = null;
    for (;;) {
      if (!lifetime && this._isWordTok(this.peek(), "this") && this._peekOffset(1)?.type === "KEYWORD" && this._peekOffset(1)?.value === "round") {
        this.advance();
        this.consume("KEYWORD", "round");
        lifetime = "round";
        continue;
      }
      if (!per) {
        const nextPer = this._parseOptionalPerAmount();
        if (nextPer) { per = nextPer; continue; }
      }
      if (!target) {
        const nextTarget = this._parseOptionalOnOrToTarget();
        if (nextTarget) { target = nextTarget; continue; }
      }
      break;
    }
    const tok = this.peek();
    const after = this._peekOffset(1);
    if (this._isWordTok(tok, "this") && this._isWordTok(after, "turn")) {
      throw new ParseError("'this turn' doesn't work on Reactions; a credit already lasts until the next Turn Start ('this round' keeps it until the round ends)", tok);
    }
    if (this._isWordTok(tok, "next")) {
      const words = this._isWordTok(after, "round") || this._isWordTok(after, "turn") ? `next ${after.value}` : "next";
      throw new ParseError(`Reactions can't wait for '${words}'; they're gained right away ('this round' keeps one until the round ends)`, tok);
    }
    return { per, target, lifetime };
  }

  /** What a `spend N ... Reaction` accepts, or null when it's a status spend. */
  _parseReactionSpendKinds() {
    if (this._reactionNounAt(0)) {
      this.advance();
      return { acceptKinds: [], order: null };
    }
    const first = this.peek();
    if (this._isWordTok(first, "any") && this._reactionNounAt(1)) {
      this.advance();
      this.advance();
      return { acceptKinds: [], order: "any" };
    }
    if (this._isWordTok(first, "defensive") && this._reactionNounAt(1)) {
      this.advance();
      this.advance();
      return { acceptKinds: ["block", "evade"], order: null };
    }
    const kinds = [];
    let offset = 0;
    for (;;) {
      const kind = this._peekReactionKind(offset);
      if (!kind) return null;
      kinds.push(kind.kind);
      offset += kind.length;
      if (this._isWordTok(this._peekOffset(offset), "or")) {
        offset += 1;
        continue;
      }
      break;
    }
    if (!this._reactionNounAt(offset)) return null;
    for (let i = 0; i <= offset; i++) this.advance();
    return { acceptKinds: [...new Set(kinds.filter((kind) => kind !== "universal"))], order: null };
  }

  parseNaturalPauseAction() {
    this.consume("KEYWORD", "pause");
    const statusName = this.parseStatusName();
    let timing = this._parseOptionalTiming();
    let target = this._parseOptionalOnOrToTarget() ?? "self";
    if (!timing) timing = this._parseOptionalTiming() ?? "round";
    return {
      type: "Action",
      verb: "pause",
      noun: "status",
      argument: statusName,
      amount: null,
      per: null,
      target,
      timing,
    };
  }

  parseNaturalRollAction() {
    this.consume("KEYWORD", "roll");
    if (!this.check("DICE")) {
      throw new ParseError(`Expected dice formula after 'roll', got '${this.peek().value}'`, this.peek());
    }
    const formula = this.consume("DICE").value;
    const { bind, tag } = this._parseOptionalRollBindAndTag();
    return {
      type: "Action",
      verb: "roll",
      noun: null,
      argument: bind,
      amount: { type: "DICE", value: formula },
      bind,
      tag,
      per: null,
      target: null,
      pool: null,
    };
  }

  parseNaturalAdvantageAction() {
    const verbTok = this.peek();
    if (!verbTok || (verbTok.value !== "advantage" && verbTok.value !== "disadvantage")) {
      throw new ParseError(`Expected 'advantage' or 'disadvantage', got '${verbTok?.value}'`, verbTok ?? this.peek());
    }
    this.advance();
    return {
      type: "Action",
      verb: verbTok.value,
      noun: null,
      argument: null,
      amount: { type: "NUMBER", value: 1 },
      per: null,
      target: this._parseOptionalOnOrToTarget() ?? "self",
      pool: null,
    };
  }

  // Halving removes ceil(stacks / 2); doubling adds the current stack count.
  _desugarStatusScaleAction(kind) {
    const statusName = this.parseStatusName();
    const target = this._parseOptionalOnOrToTarget() ?? "self";

    const stackPath = { type: "Path", segments: [target, "status", statusName] };
    const amount = kind === "halve"
      ? {
        type: "ACCESSOR",
        expr: {
          type: "BinOp",
          op: "//c",
          left: stackPath,
          right: { type: "Num", value: 2 },
        },
      }
      : { type: "ACCESSOR", expr: stackPath };

    return {
      type: "Action",
      verb: kind === "halve" ? "remove" : "add",
      noun: "status",
      argument: statusName,
      amount,
      per: null,
      target,
    };
  }

  _desugarStatusClearAllAction() {
    const statusName = this.parseStatusName();
    const target = this._parseOptionalOnOrToTarget() ?? "self";
    return {
      type: "Action",
      verb: "remove",
      noun: "status",
      argument: statusName,
      amount: {
        type: "ACCESSOR",
        expr: { type: "Path", segments: [target, "status", statusName] },
      },
      per: null,
      target,
    };
  }

  // ── Spend ─────────────────────────────────────────────────────────────────
  parseSpendStatement() {
    const spend = this.parseSpendBody();
    this.consumeStatementEnd();
    if (spend.reactionSpend) {
      return { type: "Statement", condition: null, reactionSpend: spend.reactionSpend, actions: spend.actions, polarity: null };
    }
    return { type: "Statement", condition: spend.condition, actions: spend.actions, polarity: null };
  }

  parseSpendBody() {
    this.consume("KEYWORD", "spend");

    let spendAmount;
    if (this.check("NUMBER")) {
      spendAmount = { type: "NUMBER", value: Number(this.consume("NUMBER").value) };
    } else if (this.check("DICE")) {
      spendAmount = { type: "DICE", value: this.consume("DICE").value };
    } else if (this.check("ACCESSOR")) {
      spendAmount = { type: "ACCESSOR", expr: parseAccessorExpression(this.consume("ACCESSOR").value) };
    } else {
      throw new ParseError(`Expected amount after 'spend', got '${this.peek().value}'`, this.peek());
    }

    const reactionKinds = this._parseReactionSpendKinds();
    if (reactionKinds) {
      if (this.check("KEYWORD", "on")) {
        this.consume("KEYWORD", "on");
        const tok = this.peek();
        if (tok.value !== "self") throw new ParseError(`Only self can spend its own Reactions, got '${tok.value}'`, tok);
        this.consume("KEYWORD");
      }
      this.consume("KEYWORD", "to");
      if (this.check("KEYWORD", "do")) this.consume("KEYWORD", "do");
      const actions = this.parseNaturalActionChain();
      return {
        reactionSpend: { amount: spendAmount, acceptKinds: reactionKinds.acceptKinds, order: reactionKinds.order },
        actions,
      };
    }

    const statusName = this.parseStatusName();

    let spendTarget = "self";
    if (this.check("KEYWORD", "on")) {
      this.consume("KEYWORD", "on");
      const tok = this.peek();
      if (tok.type !== "VARIABLE" && !ALL_TARGETS.has(tok.value)) throw new ParseError(`Expected target after 'on' in spend, got '${tok.value}'`, tok);
      spendTarget = tok.type === "VARIABLE" ? `$${this.advance().value}` : this.consume("KEYWORD").value;
    }

    this.consume("KEYWORD", "to");
    if (this.check("KEYWORD", "do")) this.consume("KEYWORD", "do");
    const gainActions = this.parseNaturalActionChain();

    spendAmount.snapshot = true;

    const condition = {
      type: "Condition",
      lhs: { type: "ACCESSOR", expr: { type: "Path", segments: [spendTarget, "status", statusName] } },
      operator: ">=",
      rhs: spendAmount,
    };

    const loseAction = {
      type: "Action",
      verb: "remove", noun: "status", argument: statusName,
      amount: spendAmount, per: null, target: spendTarget,
    };

    return { condition, actions: [...gainActions, loseAction] };
  }
}

// ── Math-expression parser ────────────────────────────────────────────────────

/** Next token can start a factor, so a following `%` is modulo, not postfix percent. */
function _canStartExprFactor(tok) {
  if (!tok) return false;
  if (tok.type === "NUMBER" || tok.type === "DICE" || tok.type === "STRING") return true;
  if (tok.type === "LPAREN" || tok.type === "ACCESSOR" || tok.type === "VARIABLE") return true;
  if (tok.type === "IDENT" || tok.type === "KEYWORD") return true;
  if (tok.type === "MATHOP" && tok.value === "-") return true;
  return false;
}

export function parseAccessorExpression(raw) {
  const tokens = tokenizeExpression(raw);
  const ep = new ExprParser(tokens);
  const node = ep.parseExpr();
  ep.expect("EOF");
  return node;
}

class ExprParser {
  constructor(tokens) { this.tokens = tokens; this.pos = 0; }

  peek() { return this.tokens[this.pos]; }

  advance() { return this.tokens[this.pos++]; }

  expect(type, value) {
    const tok = this.tokens[this.pos];
    if (tok.type !== type || (value !== undefined && tok.value !== value))
      throw new ParseError(`Expected ${type}${value ? ` '${value}'` : ""} in expression, got ${tok.type} ('${tok.value}')`, tok);
    this.pos++;
    return tok;
  }

  check(type, value) {
    const tok = this.peek();
    return tok.type === type && (value === undefined || tok.value === value);
  }

  parseExpr() {
    let node = this.parseTerm();
    while (this.check("MATHOP", "+") || this.check("MATHOP", "-")) {
      const op = this.expect("MATHOP").value;
      node = { type: "BinOp", op, left: node, right: this.parseTerm() };
    }
    return node;
  }

  parseTerm() {
    let node = this.parseFactor();
    while (true) {
      if (
        this.check("MATHOP", "*") || this.check("MATHOP", "/")
        || this.check("MATHOP", "//") || this.check("MATHOP", "//c") || this.check("MATHOP", "//f")
      ) {
        const op = this.expect("MATHOP").value;
        node = { type: "BinOp", op, left: node, right: this.parseFactor() };
        continue;
      }
      if (this.check("MATHOP", "%")) {
        const next = this.tokens[this.pos + 1];
        if (_canStartExprFactor(next)) {
          this.expect("MATHOP");
          node = { type: "BinOp", op: "%", left: node, right: this.parseFactor() };
        } else {
          // Postfix % is pool fill from 0-100 or an existing percent-point value.
          this.expect("MATHOP");
          node = { type: "Percent", expr: node };
        }
        continue;
      }
      break;
    }
    return node;
  }

  parseFactor() {
    if (this.check("MATHOP", "-")) {
      this.expect("MATHOP", "-");
      return { type: "BinOp", op: "-", left: { type: "Num", value: 0 }, right: this.parseFactor() };
    }
    if (this.check("LPAREN")) {
      this.expect("LPAREN");
      const node = this.parseExpr();
      this.expect("RPAREN");
      return node;
    }
    if (this.check("NUMBER")) return { type: "Num",  value: Number(this.expect("NUMBER").value) };
    if (this.check("DICE"))   return { type: "Dice", formula: this.expect("DICE").value };
    if (this.check("VARIABLE")) {
      const name = this.expect("VARIABLE").value;
      return this.check("DOT") ? this.parsePathRest(`$${name}`) : { type: "Variable", name };
    }
    if (this.check("STRING")) {
      const name = this.expect("STRING").value;
      return { type: "Path", segments: ["self", "status", name] };
    }
    if (this.check("IDENT")) {
      const next = this.tokens[this.pos + 1];
      // Bare N is the effect intensity.
      if (this.peek().value === "N" && next?.type !== "DOT" && next?.type !== "LPAREN") {
        this.expect("IDENT");
        return { type: "EffectN" };
      }
      if (this.peek().value === "count" && next?.type === "IDENT" && next.value === "of") return this.parseCount();
      if (next?.type === "LPAREN") return this.parseCall();
      // Named roll binds take precedence over status stacks.
      return this.parsePathRest(this.expect("IDENT").value);
    }
    throw new ParseError(`Unexpected token in expression: '${this.peek().value}'`, this.peek());
  }

  parsePathRest(root) {
    const segments = [root];
    while (this.check("DOT")) {
      this.expect("DOT");
      segments.push(this.check("STRING") ? this.expect("STRING").value : this.expect("IDENT").value);
    }
    return { type: "Path", segments };
  }

  parseCount() {
    this.expect("IDENT", "count");
    this.expect("IDENT", "of");
    if (this.check("VARIABLE")) return { type: "Count", list: `$${this.expect("VARIABLE").value}` };
    const tok = this.peek();
    if (tok.type !== "IDENT" || !MULTI_TARGETS.has(tok.value)) {
      throw new ParseError(`Expected enemies, allies, all or a $list after 'count of', got '${tok.value}'`, tok);
    }
    const base = this.expect("IDENT").value;
    const filters = readSetFilters(this, () => ({ type: "ACCESSOR", expr: this.parseExpr() }));
    return { type: "Count", list: filters.length ? { type: "Set", base, filters } : base };
  }

  parseCall() {
    const nameTok = this.expect("IDENT");
    const name = nameTok.value;
    this.expect("LPAREN");
    const args = [];
    if (!this.check("RPAREN")) {
      args.push(this.parseExpr());
      while (this.check("COMMA")) {
        this.expect("COMMA");
        args.push(this.parseExpr());
      }
    }
    this.expect("RPAREN");
    this._validateMathCall(name, args, nameTok);
    return { type: "Call", name, args };
  }

  _validateMathCall(name, args, tok) {
    if (name === "min" || name === "max") {
      if (args.length < 2) {
        throw new ParseError(`'${name}()' needs at least 2 arguments, got ${args.length}`, tok);
      }
      return;
    }
    if (name === "clamp") {
      if (args.length !== 3) {
        throw new ParseError(`'clamp()' needs 3 arguments (value, lo, hi), got ${args.length}`, tok);
      }
      return;
    }
    if (name === "abs") {
      if (args.length !== 1) {
        throw new ParseError(`'abs()' needs 1 argument, got ${args.length}`, tok);
      }
      return;
    }
    throw new ParseError(`Unknown function '${name}()'`, tok);
  }
}

export class ParseError extends Error {
  constructor(message, token) {
    super(`[EasyEffects Parser] ${message} (token: ${JSON.stringify(token)})`);
    this.token = token;
  }
}