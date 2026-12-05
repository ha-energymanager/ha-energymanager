# Bad Weather Mode

Bad Weather Mode ("Weather: Restrict") makes Energy Manager hold more energy in the battery when the forecast is poor. This page explains when it turns on, what it changes, and where to see it.

The decision is made by the Energy Manager backend. The description below is based on the maintainers' explanation in [Discussion #16](https://github.com/ha-energymanager/ha-energymanager/discussions/16).

## When it turns on

Energy Manager makes a decision every 5 minutes. Bad Weather Mode is on if any one of these is true:

| Trigger | Source | Setting |
| --- | --- | --- |
| The forecast icon for today contains "storm" | `sensor.home_icon_descriptor_0` (BoM) | None |
| Today's forecast rain is higher than your limit | `sensor.home_rain_amount_max_0` (BoM) | `input_number.bad_weather_rain_today` |
| Tomorrow's forecast rain is higher than your limit | `sensor.home_rain_amount_max_1` (BoM) | `input_number.bad_weather_rain_tomorrow` |

The two rain limits are set under **Weather Settings** on the Pricing tab. The storm trigger has no setting: a forecast such as "Possible storm" turns Bad Weather Mode on even when little rain is forecast.

## What it changes

- **Amber Electric and LocalVolts:** in Normal Mode, the top two of the six battery tiers are ignored, so the battery is only exported from the bottom four tiers. High Sell Mode ignores Bad Weather Mode.
- **Flow Power and GloBird:** the bad weather export settings for your provider on the Settings tab apply.

## Where to see it

- **Energy Manager Decision card:** the first line reads "Weather: Restrict" when Bad Weather Mode is on, and "Weather: Normal" when it is off.
- **`switch.bad_weather_mode`:** on while Bad Weather Mode is on. This switch is set by Energy Manager at every decision. Turning it on or off yourself does not change the decision.
- **Bad Weather Mode card:** an optional card for the Overview dashboard. It appears only while Bad Weather Mode is on. If High Sell Price Mode is also on, it is shown for information only and says exports are not restricted. It lists the storm forecast and both rain forecasts against your limits, with the ones that are triggers in bold.

### Turning on the Bad Weather Mode card

The card is hidden by default. On the Overview dashboard, select **Show / hide**, then turn on **Bad Weather Mode**. Nothing is displayed until Bad Weather Mode is next on.

### How the card works out the reason

The backend does not report which trigger it used. The card compares the current forecast with the three triggers above. This means:

- If the forecast changes, the card can show a different reason for up to 5 minutes, until the next decision.
- If none of the triggers matches the current forecast, the card says so instead of guessing.
