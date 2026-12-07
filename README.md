# Mobile Character Sheet (Foundry VTT, dnd5e)

Players at the table open Foundry on their phone or tablet and get **only their character sheet**: no map, no music, no video. The page stays light and fast, and every change (damage, healing, spell slots, items) shows up live.

Foundry v13, dnd5e 5.x.

## Install

Manifest URL:

```
https://github.com/Manufanki/foundry-mobile-character-sheet/releases/latest/download/module.json
```

Enable **Mobile Character Sheet** in the world's module management.

## How it works for players

1. Log in as usual.
2. A window asks **Character sheet only** or **Full Foundry**. "Remember on this device" skips the question next time.
   - On phones and tablets the map is already skipped while the question is shown.
   - URL shortcut: `.../game?sheet=1` (sheet only) or `.../game?sheet=0` (full).
3. Pick your character. Players only see characters they are the **owner** of (set per player in the actor's Ownership; "Default: Owner" doesn't count). The assigned character is picked automatically.
4. The gear button opens the options:
   - **Sheet template**: *Paper sheet* (looks like the official 5e paper sheet) or *Foundry dnd5e sheet*.
   - **Dice**: roll virtually, or *enter my real dice results* (a popup asks for the numbers).
   - **Skip roll dialogs**: roll right away without the advantage/bonus window.
   - **When I log in**: ask / always sheet only / always full Foundry.
   - **Open full Foundry now**.

In full Foundry the Settings sidebar has a **Character sheet only** button, and *Configure Settings → Mobile character sheet* has the same options.

## Sheet-only mode

- Sets Foundry's own *Disable game canvas* client setting for this device (and turns it back off when you leave the mode, unless you had it on yourself).
- Doesn't load or play playlist music, sound effects or the A/V (camera) connection on this device.
- Hides the normal Foundry interface. Roll dialogs and the dice entry popup still appear on top.
- Roll results show as a short message at the bottom, and the list icon shows the last 30 rolls.

## Paper template

- **Large tablets** (at least 700 × 560 px): the boxes sit where they are on the paper sheet. Boxes with too much content (skills, attacks, features, equipment, spells) scroll on their own.
- **Phones**: the boxes are stacked in a useful order (hit points first, then abilities and skills, attacks, features, equipment …). Empty spell levels are hidden.
- Three pages: **Character**, **Spells**, **Background**.
- Tap to roll: abilities (check or save), saving throws, skills, initiative, death saves, hit dice, weapon attack and damage.
- Edit directly: hit points (damage / heal / temp HP), inspiration, XP, coins, quantities, uses, spell slots, prepared spells, personality, appearance, backstory and more. Tap an item for its description, quantity, uses and actions. All features are in one box, all gear in another.

*Allies & organizations* isn't a dnd5e field; the module stores it on the actor (`flags.mobile-character-sheet`).

## Manual dice

"Enter my real dice results" registers its own dice method, so players don't need Foundry's *Manual rolls* permission. It changes this device's *Dice configuration* (core setting) for d4–d100.
