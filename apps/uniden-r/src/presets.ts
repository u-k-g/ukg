import type { CompactSchema } from "./settings-codec";

export interface SettingsPreset {
  id: string;
  label: string;
  description: string;
  schemaPrefix: string;
  values: Record<string, number>;
}

const R7_VORTEX_RECOMMENDED_VALUES: Record<string, number> = {
  "Menu Mode": 1, // Expert
  "Detection Mode": 2, // Advanced
  "X Sensitive": 7, // 100%
  "K Sensitive": 4, // 70%
  "Ka Sensitive": 7, // 100%
  "Rear K Attenuation": 4, // 60%
  "Rear Ka Attenuation": 8, // 100%
  "Rear X Attenuation": 1, // 30%
  "GPS On/Off": 1, // On
  "Speed Camera Off/On": 1, // On
  "Speed Camera Alert Range": 1, // 1000ft
  "Red Light Camera On/Off": 1, // On
  "Red Light Camera Quiet Ride": 60, // 60mph
  "POI PassChime": 1, // Off
  "Voice On/Off": 1, // On
  "Ka Frequency Voice": 0, // Off
  "X Band On/Off": 1, // Off
  "K Band On/Off": 1, // On
  "Ka Band On/Off": 1, // On
  "Laser On/Off": 1, // On
  "Laser Gun ID On/Off": 0, // On
  "K POP On/Off": 1, // Off
  "MRCD On/Off": 0, // Off
  "Gatso RT3/4 On/Off": 1, // Off
  "Ka POP On/Off": 1, // Off
  "K Filter": 1, // On
  "Ka Filter": 1, // Off
  TSF: 0, // On
  // K Block 1: Lv 2.5, Side, 24.190-24.219
  "K Block1 Filter Mode": 12,
  "K Block1 Filter Direction": 2,
  "K Block1 Filter Minimum Frequency": 24190,
  "K Block1 Filter Maximum Frequency": 24219,
  // K Block 2: Lv 2.0, Side, 24.165-24.173
  "K Block2 Filter Mode": 11,
  "K Block2 Filter Direction": 2,
  "K Block2 Filter Minimum Frequency": 24165,
  "K Block2 Filter Maximum Frequency": 24173,
  // K Block 3: Lv 3.0, Side, 24.123-24.124
  "K Block3 Filter Mode": 13,
  "K Block3 Filter Direction": 2,
  "K Block3 Filter Minimum Frequency": 24123,
  "K Block3 Filter Maximum Frequency": 24124,
  // K User 1: Lv 1.5, Side, 24.058-24.089
  "User K Block1 Filter Mode": 10,
  "User K Block1 Filter Direction": 2,
  "User K Block1 Filter Minimum Frequency": 24058,
  "User K Block1 Filter Maximum Frequency": 24089,
  // K User 2: Lv 1.5, Side, 24.158-24.163
  "User K Block2 Filter Mode": 10,
  "User K Block2 Filter Direction": 2,
  "User K Block2 Filter Minimum Frequency": 24158,
  "User K Block2 Filter Maximum Frequency": 24163,
  // K User 3: Lv 1.5, Side, 24.230-24.235
  "User K Block3 Filter Mode": 10,
  "User K Block3 Filter Direction": 2,
  "User K Block3 Filter Minimum Frequency": 24230,
  "User K Block3 Filter Maximum Frequency": 24235,
  // K User 4-5: Unused (Off)
  "User K Block4 Filter Mode": 7,
  "User K Block5 Filter Mode": 7,
  "K Narrow/Wide/Extended": 1, // Wide
  "Ka Narrow/Wide/Segmentation": 2, // Segmentation (2/4/5/6/8)
  "Ka Seg1 33.399Ghz – 33.705Ghz": 1, // Off
  "Ka Seg2 33.705Ghz – 33.903Ghz": 0, // On
  "Ka Seg3 33.903Ghz – 34.191Ghz": 1, // Off
  "Ka Seg4 34.191Ghz – 34.587Ghz": 0, // On
  "Ka Seg5 34.587Ghz – 34.803Ghz": 0, // On
  "Ka Seg6 34.803Ghz – 35.163Ghz": 0, // On
  "Ka Seg7 35.163Ghz – 35.379Ghz": 1, // Off
  "Ka Seg8 35.379Ghz – 35.613Ghz": 0, // On
  "Ka Seg9 35.613Ghz – 35.701Ghz": 1, // Off
  Priority: 2, // Ka MRCD
  "Mute Memory Band Option": 0, // X K
  "Auto Mute Memory On/Off": 1, // On
  "Auto Mute Memory Band Option": 0, // X K
  "All Threat Display": 0, // On
  "Background Color": 5, // Red
  "X Band Arrow Color": 6, // Red
  "K Band Arrow Color": 2, // Yellow
  "MRCD Arrow Color": 6, // Red
  "Gatsp RT3/4 Arrow Color": 6, // Red
  "Ka Band Arrow Color": 5, // Blue
  "X Band Color": 8, // Signal
  "K Band Color": 8, // Signal
  "MRCD Color": 8, // Signal
  "Gatso RT3/4 Color": 8, // Signal
  "Ka Band Color": 8, // Signal
  "Main Display": 2, // Time
  "Scan Icon": 1, // Off
  "Left Display": 4, // Speed
  "Alert Display": 1, // Type 1
  "Speed Unit": 1, // mph
  "X Band Alert Tone": 1,
  "K Band Alert Tone": 2,
  "K Band Bogey Tone": 2,
  "K Band Bogey Level": 4,
  "MRCD Alert Tone": 7,
  "Gatso RT3/4 Alert Tone": 8,
  "Ka Band Alert Tone": 3,
  "Ka Band Bogey Tone": 1,
  "Laser Alert Tone": 4,
  "Auto Mute Alert Level": 7,
  "Auto Mute Volume": 1,
  "Alert Temporary Volume": 0, // On
  "Rear K Band Mute": 1, // Off
  "Dark mode Brightness": 4, // Bright
  "Auto Dim Set Bright Brightness": 4, // Bright
  "Auto Dim Set Dim Brightness": 3, // Dim
  "Quiet Ride": 35, // 35mph
  "Quiet Ride MRCD On/Off": 0, // On
  "Quiet Ride Volume": 1,
  "Limit Speed": 0, // Off
  "Low Battery Warning": 0, // On
  "Vehicle Battery Saver": 0, // On
  "Self Test": 0, // Off
  "Memory Quota": 1, // 1750/250
};

const R7_VORTEX_PERSONAL_VALUES: Record<string, number> = {
  ...R7_VORTEX_RECOMMENDED_VALUES,
  "Main Volume": 4,
  "Voice On/Off": 0, // Off
  "Ka Frequency Voice": 1, // On
  "K Narrow/Wide/Extended": 0, // Narrow
  "Ka Seg7 35.163Ghz – 35.379Ghz": 0, // On (2/4/5/6/7/8)
  "Left Display": 5, // Speed + Compass
  "K Band Bogey Tone": 6, // Off
  "Rear K Band Mute": 0, // On
  "Quiet Ride": 40, // 40mph
  "Quiet Ride Volume": 0,
  GMT: -8,
  DST: 1, // Off
  "Low Battery Warning": 1, // Off
  "Vehicle Battery Saver": 1, // Off
};

const R7_UKG_VALUES: Record<string, number> = {
  ...R7_VORTEX_RECOMMENDED_VALUES,
  "Main Volume": 5,
  "Voice On/Off": 0, // Off
  "Ka Frequency Voice": 1, // On
  "Quiet Ride": 35, // 35mph (closest 5mph R7 step to 37mph)
  "Quiet Ride Volume": 0,
  "Ka Seg7 35.163Ghz – 35.379Ghz": 0, // On (2/4/5/6/7/8)
  "Left Display": 5, // Speed + Compass
  "Low Battery Warning": 1, // Off
  "Vehicle Battery Saver": 1, // Off
  "Speed Camera Alert Range": 4, // 3000ft (R7 firmware max)
  "POI PassChime": 0, // On
  "Red Light Camera Quiet Ride": 85, // 85mph
};

export const PRESETS: SettingsPreset[] = [
  {
    id: "r7-ukg",
    label: "ukg.",
    description:
      "Vortex Recommended base with Vol 5, Voice Off, Ka Freq Voice On, Ka Seg 7 On, Quiet Ride 35mph/Vol 0, Speed+Compass, Batt Warning/Saver Off, Speed Cam 3000ft, POI PassChime On, RLC Q-Ride 85mph.",
    schemaPrefix: "R7_",
    values: R7_UKG_VALUES,
  },
  {
    id: "r7-vortex-recommended",
    label: "Vortex Recommended",
    description:
      "Vortex Radar General Recommended R7 settings (Advanced, K Wide, Ka Seg 2/4/5/6/8, K Blocks 1-3 + User 1-3, Quiet Ride 35mph).",
    schemaPrefix: "R7_",
    values: R7_VORTEX_RECOMMENDED_VALUES,
  },
  {
    id: "r7-vortex-personal",
    label: "Vortex Personal",
    description:
      "Vortex Radar Personal R7 settings (Voice Off, Ka Freq Voice On, K Narrow, Ka Seg 2/4/5/6/7/8, Rear K Mute On, Quiet Ride 40mph, GMT-8).",
    schemaPrefix: "R7_",
    values: R7_VORTEX_PERSONAL_VALUES,
  },
];

export function getPresetsForSchema(schemaName: string): SettingsPreset[] {
  return PRESETS.filter((p) => schemaName.startsWith(p.schemaPrefix));
}

export function applyPreset(
  schema: CompactSchema,
  currentValues: number[],
  preset: SettingsPreset,
): { next: number[]; appliedCount: number } {
  const next = currentValues.slice();
  let appliedCount = 0;
  for (const menu of schema.menus) {
    if (menu.n in preset.values) {
      next[menu.i] = preset.values[menu.n];
      appliedCount++;
    }
  }
  return { next, appliedCount };
}
