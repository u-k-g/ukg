# Uniden R7 presets

Presets live in [presets.ts](./src/presets.ts) and target the `R7_v143`, `R7_v146`, and `R7_v151` (firmware `v1.51` through `v1.53`) settings schemas.

## Source

Vortex Recommended and Vortex Personal come from the Vortex Radar Uniden R7 setup guide:

https://www.vortexradar.com/2019/04/how-to-set-up-configure-uniden-r7-radar-detector/

## Vortex Recommended (`r7-vortex-recommended`)

General North American configuration built for highway and city driving with K-band and Ka-band enforcement.

### Changes from Uniden R7 factory defaults

Uniden R7 factory defaults live in detector firmware (applied via Factory Reset on the unit). The table below lists the settings Vortex Recommended changes from R7 factory defaults.

| Setting                                 | R7 factory default            | Vortex Recommended                   | Mechanism                                                       |
| --------------------------------------- | ----------------------------- | ------------------------------------ | --------------------------------------------------------------- |
| Menu Mode                               | Basic                         | Expert                               | Exposes all menu options on the detector                        |
| Detection Mode                          | Highway                       | Advanced                             | Enables per-band front and rear sensitivity percentages         |
| K Sensitive                             | 100% (Highway)                | 70%                                  | Reduces K-band false range while keeping police K detection     |
| Rear K Attenuation                      | 100%                          | 60%                                  | Lowers rear K-band sensitivity against following BSM cars       |
| Rear X Attenuation                      | 100%                          | 30%                                  | Lowers rear X-band sensitivity                                  |
| Red Light Camera Quiet Ride             | Off                           | 60 mph                               | Mutes red-light camera alerts above 60 mph (highway overpasses) |
| POI PassChime                           | On                            | Off                                  | Stops the pass chime after clearing a camera or user mark       |
| Laser Gun ID On/Off                     | Off                           | On                                   | Displays the lidar gun pulse-rate ID on screen                  |
| Ka Filter                               | On                            | Off                                  | Disables Ka filtering for maximum Ka responsiveness             |
| TSF                                     | Off                           | On                                   | Blocks roadside K-band traffic-flow sensors                     |
| K Block1 Filter Mode / Direction / Freq | Off (or factory default weak) | Level 2.5, Side, `24.190–24.219 GHz` | Filters Honda/Acura BSM falses                                  |
| K Block2 Filter Mode / Direction / Freq | Off                           | Level 2.0, Side, `24.165–24.173 GHz` | Filters Mazda BSM falses                                        |
| K Block3 Filter Mode / Direction / Freq | Off                           | Level 3.0, Side, `24.123–24.124 GHz` | Filters GM BSM falses                                           |
| User K Block1                           | Off                           | Level 1.5, Side, `24.058–24.089 GHz` | Filters lower-K BSM falses                                      |
| User K Block2                           | Off                           | Level 1.5, Side, `24.158–24.163 GHz` | Filters mid-K BSM falses                                        |
| User K Block3                           | Off                           | Level 1.5, Side, `24.230–24.235 GHz` | Filters upper-K BSM falses                                      |
| Ka Narrow/Wide/Segmentation             | Wide                          | Segmentation                         | Sweeps only enabled Ka segments for faster Ka response          |
| Ka Seg1 (`33.399–33.705 GHz`)           | On (Wide)                     | Off                                  | Unused in North America                                         |
| Ka Seg3 (`33.903–34.191 GHz`)           | On (Wide)                     | Off                                  | Unused in North America                                         |
| Ka Seg7 (`35.163–35.379 GHz`)           | On (Wide)                     | Off                                  | Leaves 2/4/5/6/8 active (33.8, 34.7, 35.5 GHz)                  |
| Ka Seg9 (`35.613–35.701 GHz`)           | On (Wide)                     | Off                                  | Unused in North America                                         |
| Auto Mute Memory On/Off                 | Off                           | On                                   | Learns and GPS-locks recurring stationary X/K falses            |
| All Threat Display                      | Off                           | On                                   | Shows simultaneous radar threats on screen                      |
| Background Color                        | Blue                          | Red                                  | Display color preference                                        |
| K Band Arrow Color                      | Red                           | Yellow                               | Distinguishes K arrows from X and Ka                            |
| Ka Band Arrow Color                     | Red                           | Blue                                 | Distinguishes Ka arrows from X and K                            |
| X / K / MRCD / Gatso / Ka Band Color    | Single color                  | Signal                               | Colors band indicator by signal strength                        |
| Scan Icon                               | On                            | Off                                  | Hides the animated scanning dot                                 |
| Auto Mute Alert Level                   | Off / Level 8                 | Level 7                              | Drops volume after 3 seconds for alerts at or below level 7     |
| Auto Mute Volume                        | Volume 2                      | Volume 1                             | Lowers auto-muted alerts to volume 1                            |
| Quiet Ride                              | Off                           | 35 mph                               | Mutes X and K alerts below 35 mph                               |
| Quiet Ride MRCD On/Off                  | Off                           | On                                   | Applies Quiet Ride threshold to MRCD alerts                     |
| Quiet Ride Volume                       | Volume 0                      | Volume 1                             | Plays a quiet volume 1 beep below Quiet Ride speed              |
| Self Test                               | On                            | Off                                  | Skips the power-on self-test sequence                           |

### Complete Vortex Recommended baseline (110 settings)

Every setting written by `r7-vortex-recommended` in [presets.ts](./src/presets.ts).

#### User Preference

- Menu Mode = `Expert`
- Detection Mode = `Advanced`
- Auto Mute Memory On/Off = `On`
- Speed Unit = `mph`
- Low Battery Warning = `On`
- Vehicle Battery Saver = `On`
- Self Test = `Off`
- Memory Quota = `1750/250`

#### Band Setting

- X Band On/Off = `Off`
- K Band On/Off = `On`
- Ka Band On/Off = `On`
- Laser On/Off = `On`
- Laser Gun ID On/Off = `On`
- K POP On/Off = `Off`
- Ka POP On/Off = `Off`
- MRCD On/Off = `Off`
- Gatso RT3/4 On/Off = `Off`
- X Sensitive = `100%`
- K Sensitive = `70%`
- Ka Sensitive = `100%`
- Rear X Attenuation = `30%`
- Rear K Attenuation = `60%`
- Rear Ka Attenuation = `100%`
- K Filter = `On`
- Ka Filter = `Off`
- TSF = `On`
- K Block1 = `Level 2.5`, `Side`, `24190–24219`
- K Block2 = `Level 2.0`, `Side`, `24165–24173`
- K Block3 = `Level 3.0`, `Side`, `24123–24124`
- User K Block1 = `Level 1.5`, `Side`, `24058–24089`
- User K Block2 = `Level 1.5`, `Side`, `24158–24163`
- User K Block3 = `Level 1.5`, `Side`, `24230–24235`
- User K Block4 Filter Mode = `Off`
- User K Block5 Filter Mode = `Off`
- K Narrow/Wide/Extended = `Wide`
- Ka Narrow/Wide/Segmentation = `Segmentation`
- Ka Seg 1 / 3 / 7 / 9 = `Off`
- Ka Seg 2 / 4 / 5 / 6 / 8 = `On`
- Priority = `Ka MRCD`
- Mute Memory Band Option = `X K`
- Auto Mute Memory Band Option = `X K`
- Rear K Band Mute = `Off`
- Quiet Ride MRCD On/Off = `On`

#### GPS

- GPS On/Off = `On`
- Speed Camera Off/On = `On`
- Speed Camera Alert Range = `1000ft`
- Red Light Camera On/Off = `On`
- Red Light Camera Quiet Ride = `60 mph`
- POI PassChime = `Off`
- Quiet Ride = `35 mph`
- Limit Speed = `Off`

#### Sound

- Voice On/Off = `On`
- Ka Frequency Voice = `Off`
- X Band Alert Tone = `Tone 1`
- K Band Alert Tone = `Tone 2`
- K Band Bogey Tone = `Tone 2`
- K Band Bogey Level = `Level 4`
- MRCD Alert Tone = `Tone 7`
- Gatso RT3/4 Alert Tone = `Tone 8`
- Ka Band Alert Tone = `Tone 3`
- Ka Band Bogey Tone = `Tone 1`
- Laser Alert Tone = `Tone 4`
- Auto Mute Alert Level = `Level 7`
- Auto Mute Volume = `Volume 1`
- Alert Temporary Volume = `On`
- Quiet Ride Volume = `Volume 1`

#### Display

- All Threat Display = `On`
- Background Color = `Red`
- X / MRCD / Gatso RT3/4 Arrow Color = `Red`
- K Band Arrow Color = `Yellow`
- Ka Band Arrow Color = `Blue`
- X / K / MRCD / Gatso / Ka Band Color = `Signal`
- Main Display = `Time`
- Scan Icon = `Off`
- Left Display = `Speed`
- Alert Display = `Type 1`
- Dark mode Brightness = `Bright`
- Auto Dim Set Bright Brightness = `Bright`
- Auto Dim Set Dim Brightness = `Dim`

## Vortex Personal (`r7-vortex-personal`)

Built on top of Vortex Recommended with 14 changes tuned for quieter K-band driving in Ka-dominant regions and switched ignition power.

| Setting                       | Vortex Recommended | Vortex Personal   | Reason                                                                |
| ----------------------------- | ------------------ | ----------------- | --------------------------------------------------------------------- |
| Main Volume                   | Unchanged          | `Volume 4`        | Cabin comfort level                                                   |
| Voice On/Off                  | `On`               | `Off`             | Silences routine spoken announcements                                 |
| Ka Frequency Voice            | `Off`              | `On`              | Announces exact Ka frequency (`33.8`, `34.7`, `35.5`) on Ka alerts    |
| K Narrow/Wide/Extended        | `Wide`             | `Narrow`          | Drops outer K edges where BSM and door falses cluster                 |
| Ka Seg7 (`35.163–35.379 GHz`) | `Off`              | `On`              | Adds margin below 35.5 GHz (`2/4/5/6/7/8`)                            |
| Left Display                  | `Speed`            | `Speed + Compass` | Shows heading next to speed                                           |
| K Band Bogey Tone             | `Tone 2`           | `Off`             | Stops extra chimes from multiple K-band BSM cars                      |
| Rear K Band Mute              | `Off`              | `On`              | Silences K alerts coming from behind                                  |
| Quiet Ride                    | `35 mph`           | `40 mph`          | Mutes K alerts up to 40 mph                                           |
| Quiet Ride Volume             | `Volume 1`         | `Volume 0`        | Makes low-speed K alerts silent                                       |
| GMT                           | Unchanged          | `-8`              | Pacific Time (overridden by Auto Timezone in the web UI when enabled) |
| DST                           | Unchanged          | `Off`             | Overridden by Auto Timezone in the web UI when enabled                |
| Low Battery Warning           | `On`               | `Off`             | Hardwired to switched ignition power                                  |
| Vehicle Battery Saver         | `On`               | `Off`             | Hardwired to switched ignition power                                  |

## `ukg.` (`r7-ukg`)

Built on top of Vortex Recommended with 13 differences (keeping `K Wide` and `K Band Bogey Tone Tone 2` for cross-country US driving).

| Setting                       | Vortex Recommended | `ukg.`            | Notes                                                                                         |
| ----------------------------- | ------------------ | ----------------- | --------------------------------------------------------------------------------------------- |
| Main Volume                   | Unchanged          | `Volume 5`        |                                                                                               |
| Voice On/Off                  | `On`               | `Off`             | R7 has no separate Laser Voice toggle; Laser still plays `Tone 4` and displays `Laser Gun ID` |
| Ka Frequency Voice            | `Off`              | `On`              | Speaks exact Ka frequency without general voice chatter                                       |
| Ka Seg7 (`35.163–35.379 GHz`) | `Off`              | `On`              | Enables segments `2/4/5/6/7/8`                                                                |
| Quiet Ride                    | `35 mph`           | `40 mph`          | Silences X/K falses up to 40 mph                                                              |
| Quiet Ride Volume             | `Volume 1`         | `Volume 0`        | Silent X/K below Quiet Ride speed                                                             |
| Left Display                  | `Speed`            | `Speed + Compass` |                                                                                               |
| Low Battery Warning           | `On`               | `Off`             | Switched ignition power                                                                       |
| Vehicle Battery Saver         | `On`               | `Off`             | Switched ignition power                                                                       |
| Speed Camera Alert Range      | `1000ft`           | `3000ft`          | R7 firmware maximum (options are `Auto`, `1000ft`, `2000ft`, `2500ft`, `3000ft`)              |
| POI PassChime                 | `Off`              | `On`              | Chimes when passing a camera or user mark                                                     |
| Red Light Camera Quiet Ride   | `60 mph`           | `80 mph`          | Keeps red-light camera warnings active up to 80 mph                                           |
| Rear K Band Mute              | `Off`              | `On`              | Silences K alerts from behind (blind-spot monitors); the alert still shows on screen          |
