# Contributing Cards to the Energy Manager Dashboard

This guide describes the dashboard layout architecture introduced in Energy Manager v2.1.

Energy Manager welcomes proposals for new dashboard cards. If you've made a card that could benefit other users, you can submit it through a GitHub pull request for review.

**Submitting a card does not guarantee it will be included.** The Energy Manager maintainer will review each proposal for usefulness, compatibility, reliability, clarity, and impact on the existing dashboard.

This guide applies to the shared card catalogue used by the `custom:energy-manager-layout` dashboard in [`config/dashboards/energy_manager_pv.yaml`](config/dashboards/energy_manager_pv.yaml). Add cards to [`config/dashboards/energy_manager_cards.yaml`](config/dashboards/energy_manager_cards.yaml).

## Before you start

- Check the existing card catalogue first to avoid duplicating an existing card.
- Prefer cards that use entities already provided by Energy Manager or standard Home Assistant integrations.
- Make the card useful for more than just your particular system. If it requires optional hardware, an electricity provider, or a particular integration, document that requirement and use an appropriate conditional card where possible.
- Avoid new third-party custom-card dependencies unless they are genuinely needed. Explain any additional dependencies in the pull request; do not assume they will be accepted.
- Do not introduce new helpers, services, entities, scripts, automations, or backend changes just to support a dashboard card without explaining and separately proposing those requirements.
- Keep your change limited to the proposed card and any directly necessary documentation. Do not reformat or rearrange unrelated YAML.

## 1. Find the correct location

Open [`config/dashboards/energy_manager_cards.yaml`](config/dashboards/energy_manager_cards.yaml). This file contains a top-level list of card definitions shared by the customisable dashboard tabs.

The Overview view in `energy_manager_pv.yaml` loads the catalogue as follows:

```yaml
views:
  - type: custom:energy-manager-layout
    icon: mdi:home-lightning-bolt
    path: em-overview
    title: Overview
    layout_columns: 3
    cards: []
    em_card_catalogue: !include energy_manager_cards.yaml
```

**Add your proposed card to the existing list in `energy_manager_cards.yaml`.** Follow the indentation of the existing cards, with `view_layout:` at the same level as the card's `type:`.

Leave the Overview view's `cards: []` unchanged. The Layout Manager creates cards as needed from the shared catalogue and requires the native cards list to remain empty. Do not create another top-level `views:` entry for an ordinary catalogue card.

Users can select cards from the shared catalogue for their own customisable dashboard tabs. These tabs are managed by the Layout Manager and are not separate YAML views. Other Home Assistant dashboard views, such as Pricing and Settings, are outside the scope of this guide.

## 2. Add the required layout information

Every proposed catalogue card should have a `view_layout` section so Energy Manager can identify and arrange it.

```yaml
view_layout:
  em_id: example-solar-summary
  em_name: Solar Summary
  em_column: 1
  em_order: 99
  em_width: 12
  em_hidden: true
```

| Setting | Purpose |
| --- | --- |
| `em_id` | **Required.** A stable, unique identifier for the card, such as `example-solar-summary`. Never reuse an existing card ID. |
| `em_name` | **Required for contributions.** Readable name shown in the dashboard's customisation and card selection controls. |
| `em_column` | Default column using a zero-based index: `0` = left, `1` = centre, `2` = right in the standard three-column layout. The Layout Manager adapts the placement to the configured column count. |
| `em_order` | Default order within the column. Use an appropriate number; the maintainer may adjust it during review. |
| `em_width` | Default horizontal width from `1` to `12`, measured within the card's main column. `12` fills the column; `6` takes half. |
| `em_hidden` | Set to `true` to make a new optional card hidden by default, so users can opt in. |
| `em_default_tab` | Optional default tab classification: `overview` (the default) or `inverter`. This affects initial card selection and does not restrict users to a particular tab. |
| `em_picker_conditions` | Optional list of entity-state conditions controlling whether the card is available in the card selection catalogue. This is separate from the card's rendering conditions. |

**Use `em_hidden: true` for community-submitted cards unless there is a compelling reason for them to be visible by default.** This keeps updates from cluttering users' dashboards.

The Layout Manager lets users select, move, horizontally resize, lock, and show or hide optional cards. Shipped layout values are defaults, not permanent positions.

### Reserved layout options

Do not set the following options on community cards without explicit maintainer approval:

| Setting | Purpose |
| --- | --- |
| `em_required` | Prevents an included card from being hidden on the primary Overview tab. It does not enforce inclusion across all customisable tabs in v2.1. |
| `em_fixed` | Places a fixed, non-editable system card on customisable tabs whenever its rendering conditions are met. Fixed cards are not offered as ordinary selectable cards. |
| `em_locked` | Locks a card by default. Users should normally decide which optional cards to lock. |
| `em_duplicate_of` | Associates a duplicate catalogue definition with a canonical card ID. |
| `em_companion_of` | Associates a companion card with another card so that it can be rendered alongside the parent card. |

Required and fixed cards are reserved for essential Energy Manager controls and system notifications.

### Dashboard tabs and device layouts

Energy Manager stores customisable dashboard tabs separately for each Home Assistant user. Users can normally have up to eight tabs, with independently configured desktop, tablet and mobile column counts of between one and eight columns per tab.

Card positions can be customised independently for each device layout. Card widths and locking settings are shared across device layouts within the same tab. Visibility can be configured separately by device.

The `em_column`, `em_order` and `em_width` settings provide initial layout defaults. Do not assume that a card will always appear in the same column or at the same width on every user's dashboard.

Tablet and mobile arrangements can be customised from a desktop browser. Dragging cards is disabled on mobile-sized screens.

## 3. Example: a simple Markdown card

This example uses a standard Energy Manager sensor and requires no additional custom card component:

```yaml
- type: markdown
  content: |
    ## Grid Buy Price
    Current import price: **{{ states('sensor.grid_buy_price') }} $/kWh**
  view_layout:
    em_id: community-grid-buy-price
    em_name: Grid Buy Price Summary
    em_column: 2
    em_order: 99
    em_width: 12
    em_hidden: true
```

This example uses `sensor.grid_buy_price`, which is already referenced by the Energy Manager dashboard. Your contribution should similarly use supported entities and handle `unknown` or `unavailable` values sensibly. Avoid embedding a personal entity ID that only exists in your installation.

## 4. Example: show a card only when it applies

Some cards are relevant only to a particular electricity provider, device, or feature. Follow the existing `conditional` card patterns in `energy_manager_cards.yaml`.

```yaml
- type: conditional
  conditions:
    - entity: input_boolean.example_feature_enabled
      state: "on"
  card:
    type: markdown
    content: |
      ## Example Feature
      Feature-specific information appears here.
  view_layout:
    em_id: community-example-feature
    em_name: Example Feature
    em_column: 2
    em_order: 99
    em_width: 12
    em_hidden: true
```

The entity in this example is a **placeholder, not an Energy Manager entity**. Substitute a real, supported entity and condition. Do not add a fake helper simply to make the example work.

Keep `view_layout:` on the **outer conditional card**, not inside its nested `card:` block.

By default, the Layout Manager uses the outer conditional card's conditions to determine both rendering eligibility and availability in the card selection catalogue.

If a card needs to be selectable under different conditions from those controlling its rendering, use `em_picker_conditions` within `view_layout`. For example:

```yaml
view_layout:
  em_id: community-example-feature
  em_name: Example Feature
  em_column: 2
  em_order: 99
  em_width: 12
  em_hidden: true
  em_picker_conditions:
    - entity: input_boolean.example_feature_installed
      state: "on"
```

The entity above is also a placeholder. Use a real entity representing the availability of the relevant feature or integration. The Layout Manager supports entity-state checks using `state` and `state_not`, including lists of acceptable or excluded states. All specified conditions must match. Missing entities do not match.

The picker conditions control whether the card can be selected; they do not override its rendering conditions. An inactive conditional card may therefore be selectable without being visible on the dashboard.

## 5. Card identifiers and future updates

Energy Manager stores dashboard layouts separately for each Home Assistant user and customisable dashboard tab. Saved settings include card selection, positions, widths, visibility by device, locking preferences, and desktop, tablet and mobile column configurations. Saved card preferences are associated with `em_id`.

Therefore:

- Choose a descriptive ID and keep it stable across releases.
- Check that the ID is not already used anywhere in the shared catalogue.
- Do not rename an existing card ID as part of an unrelated contribution.
- If an existing ID genuinely needs to change, discuss the migration requirements with the maintainer first. Do not assume that changing an ID will automatically preserve saved preferences.

New cards become available through the shared catalogue, subject to their eligibility conditions. Users can select them through the dashboard customisation controls. Existing layout preferences should not be reset just because another card has been added.

## 6. Test your contribution

Before opening a pull request, check as many of the following as practical:

- [ ] The YAML parses and Home Assistant accepts the dashboard configuration.
- [ ] The card renders correctly using supported Energy Manager entities.
- [ ] The card displays sensible information when entities are `unknown` or `unavailable`.
- [ ] The card looks reasonable in both light and dark themes.
- [ ] The card remains usable in desktop, tablet and mobile layouts.
- [ ] The card can be selected for different customisable dashboard tabs.
- [ ] The card can be shown, hidden, moved, locked and horizontally resized through the customisation controls.
- [ ] Card positions can be customised independently for desktop, tablet and mobile layouts using a suitable browser.
- [ ] Card visibility can be configured independently by device.
- [ ] Saved card preferences survive refreshing the dashboard and remain separate between dashboard tabs.
- [ ] Moving or resizing the card does not cause unintended overlap with neighbouring cards.
- [ ] Its `em_id` is unique within the shared catalogue and its `view_layout` configuration is present.
- [ ] New optional cards are hidden by default unless an exception has been agreed.
- [ ] Any provider-, device-, or feature-specific rendering and picker conditions behave correctly.
- [ ] No existing controls, cards, or dashboard views have been unintentionally changed.

If you cannot test something, state that in your pull request. Do not claim a card is compatible with devices, integrations, or providers you haven't tested.

## 7. Submit a pull request

1. Fork the [Energy Manager repository](https://github.com/ha-energymanager/ha-energymanager).
2. Create a branch based on the latest **`development`** branch.
3. Add your proposed card to `config/dashboards/energy_manager_cards.yaml`.
4. Commit the change and open a pull request targeting **`development`**, not `test`, `early`, or `main`.
5. Include the information below in your pull request description.

The development branch may contain changes not yet available in the released version. Check its current contribution guide and implementation before submitting your proposed card.

### Suggested pull request description

```markdown
## Proposed dashboard card
**Card name:**
**Card ID (`em_id`):**

## What does it do?
Describe the information or controls the card provides.

## Why should it be included?
Explain how it benefits Energy Manager users and why an existing card doesn't already cover the need.

## Requirements
List any required entities, integrations, devices, electricity providers, or third-party cards. State "None" if there are no additional requirements.

## Default placement
Default tab classification, column, order, width, and whether the card is hidden by default.

## Testing
Explain what you tested and on which Home Assistant setup. Mention any untested scenarios.

## Screenshots
Provide a screenshot showing the card in use, preferably in both light and dark themes if applicable.

## Other changes required
State whether any new helpers, integrations, backend behaviour, or installer/manifest changes would be necessary.
```

Remove or obscure personal information, API keys, tokens, addresses, account identifiers, and other secrets from screenshots or examples.

## Review process

The maintainer will review each submission and decide whether it provides sufficient benefit to Energy Manager users. A contribution may be accepted, revised, deferred, or declined. Factors include usefulness, clarity, compatibility, performance, maintenance burden, safety, and additional dependencies.

Please **do not modify the installer or deployment manifest just to register an ordinary new card**. Ordinary cards are defined in the existing `energy_manager_cards.yaml` catalogue, which is included by the dashboard. If your proposal requires a new custom component or another separate asset, call it out in the pull request so its installation can be reviewed explicitly.

For broader contribution rules, see [`CONTRIBUTING.md`](CONTRIBUTING.md).
