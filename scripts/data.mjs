/**
 * Collect everything the paper sheet shows from a dnd5e character.
 * Written defensively so small data model differences between dnd5e versions don't break the sheet.
 */
import { MODULE_ID } from "./constants.mjs";

const get = foundry.utils.getProperty;

function localize(label) {
  return label ? game.i18n.localize(label) : "";
}

function traitLabel(key, trait) {
  try {
    return dnd5e.documents.Trait.keyLabel(key, { trait }) ?? key;
  } catch(err) {
    return key;
  }
}

function splitCustom(custom) {
  return (custom ?? "").split(";").map(s => s.trim()).filter(Boolean);
}

/** Labels of a trait (armor, weapon, tool, languages, dr, di, dv, ci). */
function traitValues(actor, trait) {
  const config = CONFIG.DND5E.traits?.[trait];
  const path = config?.actorKeyPath ?? `system.traits.${trait}`;
  const data = get(actor, path);
  if ( !data ) return [];
  if ( trait === "languages" && data.labels?.languages ) return [...data.labels.languages];
  let values = data.value;
  if ( values instanceof Set ) values = Array.from(values);
  else if ( Array.isArray(values) ) values = [...values];
  else if ( values === undefined ) values = (trait === "tool") ? Object.keys(data) : [];
  else values = [values];
  const labels = values.map(k => traitLabel(k, trait));
  labels.push(...splitCustom(data.custom));
  return labels;
}

function activitiesOf(item) {
  const acts = item.system.activities;
  if ( !acts ) return [];
  return Array.from(acts.values ? acts.values() : acts);
}

function damageLabel(activity, item) {
  const labels = activity?.labels?.damage ?? activity?.labels?.damages ?? item.labels?.damages ?? [];
  if ( typeof labels === "string" ) return labels;
  return labels.map(d => (typeof d === "string" ? d : (d.label ?? d.formula ?? ""))).filter(Boolean).join(", ");
}

/** Short description of how an item attacks / deals damage. */
export function attackInfo(item) {
  const acts = activitiesOf(item);
  const attack = acts.find(a => a.type === "attack");
  const save = acts.find(a => a.type === "save");
  const damager = attack ?? save ?? acts.find(a => a.damage?.parts?.length || (a.type === "heal"));
  let bonus = attack?.labels?.toHit ?? "";
  if ( !bonus && item.labels?.modifier && attack ) bonus = item.labels.modifier;
  if ( !bonus && save ) bonus = save.labels?.save ?? "";
  return {
    attack, save, damager,
    bonus,
    damage: damager ? damageLabel(damager, item) : ""
  };
}

function usesInfo(item) {
  const uses = item.system.uses;
  const max = Number(uses?.max) || 0;
  if ( !max ) return null;
  const value = Number.isFinite(Number(uses.value)) ? Number(uses.value) : Math.max(0, max - (uses.spent ?? 0));
  return { value, max, spent: uses.spent ?? (max - value) };
}

function itemEntry(item) {
  return {
    id: item.id,
    name: item.name,
    img: item.img,
    quantity: item.system.quantity,
    equipped: item.system.equipped,
    hasEquip: ("equipped" in (item.system ?? {})),
    uses: usesInfo(item),
    type: item.type
  };
}

/** Preparation info for a spell (supports dnd5e 4.x and 5.x data). */
export function spellPreparation(item) {
  const sys = item.system;
  let method = sys.method;
  let prepared = sys.prepared;
  if ( method === undefined ) {
    method = sys.preparation?.mode === "prepared" ? "spell" : sys.preparation?.mode;
    prepared = sys.preparation?.mode === "always" ? 2 : Number(sys.preparation?.prepared ?? 0);
  }
  const level = sys.level ?? 0;
  const canToggle = (method === "spell") && (prepared !== 2) && (level > 0);
  return { method, prepared: Number(prepared) || 0, canToggle, always: prepared === 2 };
}

export function buildContext(actor) {
  const sys = actor.system;
  const attr = sys.attributes ?? {};
  const details = sys.details ?? {};

  // Header
  const classes = Object.values(actor.classes ?? {}).sort((a, b) => (b.system.levels ?? 0) - (a.system.levels ?? 0));
  const classLabel = classes.map(c => {
    const sub = c.subclass?.name ? ` (${c.subclass.name})` : "";
    return `${c.name}${sub} ${c.system.levels ?? ""}`.trim();
  }).join(" / ");
  const race = details.race?.name ?? (typeof details.race === "string" ? details.race : "");
  const background = details.background?.name ?? (typeof details.background === "string" ? details.background : "");
  const players = game.users.filter(u => !u.isGM && (actor.ownership?.[u.id] === CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER))
    .map(u => u.name).join(", ");

  // Abilities & saves
  const abilities = Object.entries(CONFIG.DND5E.abilities).map(([key, cfg]) => {
    const abl = sys.abilities?.[key] ?? {};
    const save = (typeof abl.save === "object") ? abl.save?.value : abl.save;
    return {
      key,
      label: localize(cfg.label),
      abbr: localize(cfg.abbreviation),
      value: abl.value ?? 10,
      mod: abl.mod ?? 0,
      // Middle-earth "Shadow" and "Permanent" (aime module): the score is used as is, no modifier, no save
      flat: isFlatAbility(key, cfg),
      save: save ?? abl.mod ?? 0,
      saveProf: Number(abl.proficient) || 0
    };
  });

  // Skills
  const skills = Object.entries(CONFIG.DND5E.skills).map(([key, cfg]) => {
    const s = sys.skills?.[key] ?? {};
    return {
      key,
      label: localize(cfg.label),
      ability: localize(CONFIG.DND5E.abilities[s.ability ?? cfg.ability]?.abbreviation),
      total: s.total ?? s.mod ?? 0,
      prof: Number(s.value ?? s.proficient) || 0
    };
  }).sort((a, b) => a.label.localeCompare(b.label, game.i18n.lang));

  // Hit dice
  const hitDice = classes.map(c => ({
    denomination: c.system.hd?.denomination ?? c.system.hitDice,
    max: c.system.hd?.max ?? c.system.levels,
    value: c.system.hd?.value ?? ((c.system.levels ?? 0) - (c.system.hitDiceUsed ?? 0))
  })).reduce((acc, hd) => {
    const existing = acc.find(x => x.denomination === hd.denomination);
    if ( existing ) { existing.max += hd.max; existing.value += hd.value; } else acc.push({ ...hd });
    return acc;
  }, []);

  // Items
  const items = actor.items.contents.sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  const weapons = items.filter(i => i.type === "weapon")
    .sort((a, b) => Number(!!b.system.equipped) - Number(!!a.system.equipped));
  const spells = items.filter(i => i.type === "spell");
  const attackSpells = spells.filter(s => (s.system.level === 0) && attackInfo(s).damager);
  const attacks = [...weapons, ...attackSpells].map(item => {
    const info = attackInfo(item);
    return { ...itemEntry(item), bonus: info.bonus, damage: info.damage,
      canAttack: !!info.attack, canDamage: !!info.damager };
  });

  // All gear in one list (weapons are listed under attacks), all features in one list
  const equipmentTypes = ["equipment", "consumable", "tool", "container", "backpack", "loot"];
  const equipment = items.filter(i => equipmentTypes.includes(i.type)).map(itemEntry);
  const features = items.filter(i => i.type === "feat").map(itemEntry);

  // Active conditions and other temporary effects
  let conditions = [];
  try {
    conditions = (actor.temporaryEffects ?? []).filter(e => !e.disabled)
      .map(e => ({ name: e.name, img: e.img ?? e.icon }))
      .filter((c, i, arr) => c.name && (arr.findIndex(x => x.name === c.name) === i));
  } catch(err) { /* ignore */ }

  // Proficiencies & languages
  const proficiencies = [];
  const addTrait = (trait, labelKey) => {
    const values = traitValues(actor, trait);
    if ( values.length ) proficiencies.push({ label: labelKey, values: values.join(", ") });
  };
  addTrait("armor", "MCS.Prof.Armor");
  addTrait("weapon", "MCS.Prof.Weapons");
  addTrait("tool", "MCS.Prof.Tools");
  addTrait("languages", "MCS.Prof.Languages");
  addTrait("dr", "MCS.Prof.Resistances");
  addTrait("di", "MCS.Prof.Immunities");
  addTrait("dv", "MCS.Prof.Vulnerabilities");
  addTrait("ci", "MCS.Prof.ConditionImmunities");

  // Spells
  const spellClasses = classes.filter(c => c.spellcasting?.progression && (c.spellcasting.progression !== "none"))
    .map(c => c.name);
  const spellAbility = attr.spellcasting;
  const spellLevels = [];
  for ( let level = 0; level <= 9; level++ ) {
    const slot = level ? (sys.spells?.[`spell${level}`] ?? {}) : null;
    const max = slot ? (Number(slot.max) || 0) : 0;
    const value = slot ? (Number(slot.value) || 0) : 0;
    spellLevels.push({
      level,
      max,
      value,
      expended: Math.max(0, max - value),
      spells: spells.filter(s => (s.system.level ?? 0) === level)
        .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang))
        .map(s => {
          const prep = spellPreparation(s);
          const props = s.system.properties;
          const has = p => (props?.has ? props.has(p) : false);
          return { id: s.id, name: s.name, img: s.img, ...prep,
            concentration: has("concentration"), ritual: has("ritual") };
        })
    });
  }
  const pact = sys.spells?.pact;
  const pactSlots = (pact && Number(pact.max)) ? { level: pact.level, max: Number(pact.max), value: Number(pact.value) || 0 } : null;

  const currencies = Object.entries(CONFIG.DND5E.currencies ?? { cp: {}, sp: {}, ep: {}, gp: {}, pp: {} })
    .sort((a, b) => (a[1].conversion ?? 0) - (b[1].conversion ?? 0))
    .reverse()
    .map(([key, cfg]) => ({ key, label: localize(cfg.abbreviation) || key.toUpperCase(), value: sys.currency?.[key] ?? 0 }));

  const xpInfo = sys.details?.xp ?? {};
  const levelReady = Number.isFinite(xpInfo.max) && (xpInfo.max > 0) && (xpInfo.value >= xpInfo.max) && ((sys.details?.level ?? 0) < 20);

  return {
    actor,
    name: actor.name,
    img: actor.img,
    classLabel,
    level: details.level,
    race,
    background,
    alignment: details.alignment ?? "",
    players,
    xp: details.xp?.value ?? 0,
    xpMax: details.xp?.max,
    inspiration: !!attr.inspiration,
    prof: attr.prof ?? 0,
    ac: attr.ac?.value ?? 10,
    init: attr.init?.total ?? attr.init?.mod ?? 0,
    speed: attr.movement?.walk ?? 0,
    speedUnits: attr.movement?.units ?? "",
    hp: {
      value: attr.hp?.value ?? 0,
      max: attr.hp?.max ?? 0,
      temp: attr.hp?.temp ?? 0,
      tempmax: attr.hp?.tempmax ?? 0
    },
    hitDice,
    hdValue: hitDice.reduce((a, h) => a + (h.value ?? 0), 0),
    hdMax: hitDice.reduce((a, h) => a + (h.max ?? 0), 0),
    death: { success: attr.death?.success ?? 0, failure: attr.death?.failure ?? 0 },
    abilities,
    skills,
    passivePerception: sys.skills?.prc?.passive ?? (10 + (sys.skills?.prc?.total ?? 0)),
    proficiencies,
    attacks,
    equipment,
    currencies,
    levelReady,
    features,
    conditions,
    personality: {
      trait: details.trait ?? "",
      ideal: details.ideal ?? "",
      bond: details.bond ?? "",
      flaw: details.flaw ?? ""
    },
    bio: {
      age: details.age ?? "",
      height: details.height ?? "",
      weight: details.weight ?? "",
      eyes: details.eyes ?? "",
      skin: details.skin ?? "",
      hair: details.hair ?? "",
      appearance: details.appearance ?? "",
      biography: details.biography?.value ?? "",
      allies: actor.getFlag(MODULE_ID, "allies") ?? "",
      notes: actor.getFlag(MODULE_ID, "notes") ?? ""
    },
    spellcasting: {
      classes: spellClasses.join(" / "),
      ability: localize(CONFIG.DND5E.abilities[spellAbility]?.label),
      dc: attr.spell?.dc ?? "",
      attack: attr.spell?.attack ?? ""
    },
    spellLevels,
    pactSlots
  };
}

/** Abilities whose score is used directly (no modifier, no rolls), like Shadow and Permanent from the aime module. */
export function isFlatAbility(key, cfg = CONFIG.DND5E.abilities[key]) {
  return ["sha", "perm"].includes(key) || (cfg?.improvement === false && cfg?.defaults?.character === 0);
}
