const R7_EXACT_DESCRIPTIONS: Record<string, string> = {
  "Menu Mode":
    "Basic hides advanced filtering and customization menus on the detector. Expert exposes every menu option.",
  "Detection Mode":
    "Highway runs full sensitivity on all bands. City lowers X and K sensitivity to cut urban falses while keeping full Ka range. Advanced uses your custom X, K, and Ka sensitivity percentages.",
  "X Sensitive":
    "Front and base X-band sensitivity from 30% to 100% in 10% steps. Active only when Detection Mode is Advanced.",
  "K Sensitive":
    "Front and base K-band sensitivity from 30% to 100% in 10% steps. Lowering to 60%-70% reduces blind-spot monitor falses in Advanced mode.",
  "Ka Sensitive":
    "Front and base Ka-band sensitivity from 30% to 100% in 10% steps. Keep at 100% in Advanced mode for maximum police Ka range.",
  "Rear K Attenuation":
    "Rear antenna K-band sensitivity relative to your base K sensitivity (100% is full rear sensitivity, 30% is most reduced). Lowering this cuts blind-spot monitor falses from cars behind you.",
  "Rear Ka Attenuation":
    "Rear antenna Ka-band sensitivity relative to your base Ka sensitivity (100% is full rear sensitivity, 30% is most reduced). Keep at 100% for full rear Ka warning.",
  "Rear X Attenuation":
    "Rear antenna X-band sensitivity relative to your base X sensitivity (100% is full rear sensitivity, 30% is most reduced).",
  "Rear Attenuation":
    "Rear antenna sensitivity balance relative to front sensitivity (100% is full rear sensitivity, lower values reduce rear alerts).",
  "GPS On/Off":
    "Enables the internal GPS receiver for speed display, Quiet Ride, camera database alerts, and GPS auto-lockouts.",
  "Speed Camera Off/On":
    "Alerts when approaching fixed speed cameras stored in the GPS database. Requires GPS On.",
  "Speed Camera Alert Range":
    "Distance ahead of a fixed speed camera where the GPS warning begins. Auto scales distance with your speed.",
  "Red Light Camera On/Off":
    "Alerts when approaching red-light cameras stored in the GPS database. Requires GPS On.",
  "Red Light Camera Quiet Ride":
    "Mutes red-light camera alerts when driving faster than this speed, preventing false alerts on highway overpasses above city intersections.",
  "POI PassChime":
    "Plays a short chime as you pass the exact GPS coordinate of a speed camera, red-light camera, or user mark.",
  "Voice On/Off":
    "Speaks radar/laser band names and system prompts out loud. Turn Off to hear tones only (Ka Frequency Voice can still speak Ka frequencies separately).",
  "Ka Frequency Voice":
    "Speaks the detected Ka frequency out loud (such as 34.7 or 35.5) so you can identify police radar or off-frequency falses without looking at the screen.",
  "X Band On/Off":
    "Enables 10.525 GHz X-band detection. Rarely used by US police outside Ohio and New Jersey; turning Off eliminates common door-opener falses.",
  "K Band On/Off":
    "Enables 24.150 GHz K-band detection. Still used by many local and rural police departments, though also shared by vehicle blind-spot monitors.",
  "Ka Band On/Off":
    "Enables 33.4-36.0 GHz Ka-band detection, the primary radar band used by US state and local police.",
  "Laser On/Off":
    "Enables police lidar (laser) detection. Laser alerts always override radar alerts with top priority.",
  "Laser Gun ID On/Off":
    "Identifies and displays the pulse-rate signature of specific police lidar guns (such as ProLaser, LTI, or DragonEye) on screen.",
  "K POP On/Off":
    "Detects brief 67 ms K-band POP bursts. Almost unused by police and increases K falses; leave Off unless needed locally.",
  "MRCD On/Off":
    "Detects low-power MultaRadar CD/CT photo radar (used in parts of AZ, IA, IL, MD, NY, PA, Alberta, and Quebec). Turning On slightly increases K-band falses.",
  "Gatso RT3/4 On/Off":
    "Detects Gatso RT3/RT4 photo radar (used in parts of CA, CO, IA, IL, MD, NY, and OH). Leave Off if not used in your area.",
  "Ka POP On/Off":
    "Detects brief 67 ms Ka-band POP bursts. Rarely used in enforcement and can slightly slow Ka response; leave Off unless needed.",
  "K Filter":
    "Filters K-band blind-spot monitor (BSM) and collision-avoidance radar from nearby vehicles. Keep On for daily driving.",
  "Ka Filter":
    "Filters Ka-band interference from leaky cheap radar detectors in nearby cars. Keep Off for maximum Ka responsiveness unless you see frequent Ka falses.",
  TSF: "Traffic Sensor Filter. Blocks K-band roadside traffic-flow sensors mounted along highways.",
  "K Block1 Filter 24.199Ghz (± 0.005)":
    "Blocks K-band blind-spot monitor falses centered near 24.199 GHz (common on Honda/Acura vehicles).",
  "K Block2 Filter 24.168Ghz (± 0.002)":
    "Blocks K-band blind-spot monitor falses centered near 24.168 GHz (common on Mazda/Acura vehicles).",
  "K Narrow/Wide/Extended":
    "Sets the K-band frequency sweep width. Wide (24.050-24.250 GHz) covers all US K guns; Narrow trims the edges to cut BSM falses; Extended adds lower European frequencies.",
  "Ka Narrow/Wide/Segmentation":
    "Controls which Ka sub-bands are scanned. Segmentation scans only the Ka segments you enable below, speeding up Ka response and cutting out-of-band falses.",
  "Ka Seg1 33.399Ghz – 33.705Ghz":
    "Ka segment 1 (33.399-33.705 GHz). Not used by standard US police radar; normally Off.",
  "Ka Seg2 33.705Ghz – 33.903Ghz":
    "Ka segment 2 (33.705-33.903 GHz). Covers US 33.8 GHz police radar (MPH guns); keep On.",
  "Ka Seg3 33.903Ghz – 34.191Ghz":
    "Ka segment 3 (33.903-34.191 GHz). Not used by standard US police radar; normally Off.",
  "Ka Seg4 34.191Ghz – 34.587Ghz":
    "Ka segment 4 (34.191-34.587 GHz). Covers lower drift margin for US 34.7 GHz radar; keep On.",
  "Ka Seg5 34.587Ghz – 34.803Ghz":
    "Ka segment 5 (34.587-34.803 GHz). Primary US 34.7 GHz police radar (Stalker guns); keep On.",
  "Ka Seg6 34.803Ghz – 35.163Ghz":
    "Ka segment 6 (34.803-35.163 GHz). Covers upper drift margin for US 34.7 GHz radar; keep On.",
  "Ka Seg7 35.163Ghz – 35.379Ghz":
    "Ka segment 7 (35.163-35.379 GHz). Lower drift margin for US 35.5 GHz radar; optional safety margin.",
  "Ka Seg8 35.379Ghz – 35.613Ghz":
    "Ka segment 8 (35.379-35.613 GHz). Primary US 35.5 GHz police radar (Kustom/Decatur guns); keep On.",
  "Ka Seg9 35.613Ghz – 35.701Ghz":
    "Ka segment 9 (35.613-35.701 GHz). Not used by standard US police radar; normally Off.",
  Priority:
    "Chooses which threat takes the main display when multiple signals appear at once. Ka MRCD prioritizes Ka over MRCD over signal strength; Laser always takes top priority.",
  "Mute Memory Band Option":
    "Chooses which bands can be manually locked out by GPS location (X and K only, or X, K, and Ka). Keep on X K so real Ka radar is never locked out.",
  "Auto Mute Memory On/Off":
    "Automatically learns and GPS-locks out recurring stationary false alerts after you pass the same location multiple times.",
  "Auto Mute Memory Band Option":
    "Chooses which bands Auto Mute Memory can lock out automatically. Keep on X K to avoid accidentally locking out Ka police radar.",
  "All Threat Display":
    "Shows up to 4 simultaneous radar signals (band, frequency, and direction) on screen instead of only the primary threat.",
  "Background Color": "Sets the base theme color for the OLED screen.",
  "X Band Arrow Color": "Sets the directional arrow color during an X-band alert.",
  "K Band Arrow Color": "Sets the directional arrow color during a K-band alert.",
  "MRCD Arrow Color": "Sets the directional arrow color during an MRCD alert.",
  "Gatsp RT3/4 Arrow Color": "Sets the directional arrow color during a Gatso RT3/4 alert.",
  "Ka Band Arrow Color": "Sets the directional arrow color during a Ka-band alert.",
  "X Band Color":
    "Sets the text color for X-band alerts. Signal matches signal strength color; Arrow matches the arrow color.",
  "K Band Color":
    "Sets the text color for K-band alerts. Signal matches signal strength color; Arrow matches the arrow color.",
  "MRCD Color":
    "Sets the text color for MRCD alerts. Signal matches signal strength color; Arrow matches the arrow color.",
  "Gatso RT3/4 Color":
    "Sets the text color for Gatso RT3/4 alerts. Signal matches signal strength color; Arrow matches the arrow color.",
  "Ka Band Color":
    "Sets the text color for Ka-band alerts. Signal matches signal strength color; Arrow matches the arrow color.",
  "Main Display":
    "Sets the idle readout shown on the right side of the OLED screen (current detection mode, scan bar, or GPS clock).",
  "Scan Icon": "Shows or hides the animated scan-cycle indicator on the idle screen.",
  "Left Display":
    "Sets the idle readout on the left side of the OLED screen (GPS speed, speed plus compass, compass, battery voltage, or elevation).",
  "Alert Display":
    "Type 1 draws a flat horizontal signal-strength bar under the band and frequency. Type 2 draws an angled signal meter.",
  "Speed Unit":
    "Switches speed and distance readouts between mph/feet and km/h/meters across the detector.",
  "X Band Alert Tone": "Selects the audio tone (1-12) played for X-band alerts.",
  "K Band Alert Tone": "Selects the audio tone (1-12) played for K-band alerts.",
  "K Band Bogey Tone":
    "Plays a chime when an additional K-band signal appears while already alerting. Set Off to stop extra chimes from multiple BSM falses.",
  "K Band Bogey Level":
    "Minimum signal strength (1-8) a new K-band signal must reach before triggering the K Bogey Tone.",
  "MRCD Alert Tone": "Selects the audio tone (1-12) played for MRCD alerts.",
  "Gatso RT3/4 Alert Tone": "Selects the audio tone (1-12) played for Gatso RT3/4 alerts.",
  "Ka Band Alert Tone": "Selects the audio tone (1-12) played for Ka-band alerts.",
  "Ka Band Bogey Tone":
    "Plays a chime when a second Ka-band signal appears while already alerting (warns if a second police unit is present).",
  "Laser Alert Tone": "Selects the audio tone (1-12) played for Laser alerts.",
  "Auto Mute On/Off":
    "Lowers alert volume to Auto Mute Volume after 3 seconds of continuous alerting, then resets 10 seconds after the signal ends.",
  "Auto Mute Alert Level":
    "Automatically lowers alerts at or below this signal strength to Auto Mute Volume after 3 seconds; stronger alerts stay at full volume. Set Off to disable Auto Mute.",
  "Auto Mute Volume": "Audio volume level (0-7) used once Auto Mute activates.",
  "Alert Temporary Volume":
    "When On, pressing volume buttons during an alert changes volume for that alert only and reverts to Main Volume afterward.",
  "Rear K Band Mute":
    "Mutes K-band alerts coming from behind the car (useful for silencing BSM cars following you, at the risk of missing rear K radar).",
  "Dark mode Brightness":
    "Sets how bright the OLED lights up during an active alert when Main Dim is set to Dark (idle screen stays off with a moving dot).",
  "Auto Dim Set Bright Brightness":
    "OLED brightness level used in daylight when Main Dim is set to Auto (controlled by the ambient light sensor).",
  "Auto Dim Set Dim Brightness":
    "OLED brightness level used at night when Main Dim is set to Auto (controlled by the ambient light sensor).",
  "Quiet Ride":
    "Lowers X and K alerts to Quiet Ride Volume whenever GPS speed is below this threshold. Ka and Laser are never muted.",
  "Quiet Ride MRCD On/Off":
    "Applies the Quiet Ride low-speed muting threshold to MRCD alerts as well.",
  "Quiet Ride Volume":
    "Alert volume (0-8) for X and K signals while driving below the Quiet Ride speed (0 is completely silent).",
  "Limit Speed":
    "Sounds a speed warning chime whenever your GPS speed exceeds this threshold. Set Off to disable.",
  GMT: "Standard time zone offset from UTC (-12 to +12) used for the GPS clock.",
  DST: "Adds 1 hour to the GPS clock when Daylight Saving Time is active.",
  "Low Battery Warning":
    "Sounds an alert if vehicle supply voltage drops below 11V. Turn Off on switched ignition power if cranking or auto start/stop triggers false warnings.",
  "Vehicle Battery Saver":
    "Powers off the R7 after sitting at 0 mph (or without GPS lock) for 1 hour. Useful on always-on 12V outlets; turn Off on switched ignition power.",
  "Self Test": "Runs a power-on startup self-test sequence each time the detector boots.",
  "Memory Quota":
    "Splits the 2,000 GPS memory slots between Mute Memory lockouts and User Marks (up to 1,750 / 250).",
  "Main Dim":
    "Sets screen brightness mode (Auto uses the light sensor; Bright/Dim/Dimmer are fixed; Dark turns the idle screen off except during alerts).",
  "Main Volume": "Primary alert audio volume (0-8).",
};

const K_BLOCK_HINTS: Record<string, string> = {
  "K Block1":
    "Preset K-block slot 1 (typically used for 24.190-24.219 GHz Honda/Acura BSM falses).",
  "K Block2":
    "Preset K-block slot 2 (typically used for 24.165-24.173 GHz Mazda/Acura BSM falses).",
  "K Block3": "Preset K-block slot 3 (typically used for 24.123-24.124 GHz GM/Mazda BSM falses).",
};

export function getR7Description(menuName: string): string | null {
  if (menuName in R7_EXACT_DESCRIPTIONS) {
    return R7_EXACT_DESCRIPTIONS[menuName];
  }

  const m =
    /^(User K Block\d|K Block\d) Filter (Mode|Direction|Minimum Frequency|Maximum Frequency)$/.exec(
      menuName,
    );
  if (m) {
    const slot = m[1];
    const field = m[2];
    const hint = K_BLOCK_HINTS[slot] ?? `Custom K-band filter slot (${slot}).`;
    if (field === "Mode") {
      return `${hint} Sets the strength threshold (Level 0.5-8.0, Weak, Max, Mute, or Off) below which K signals in this frequency window are filtered.`;
    }
    if (field === "Direction") {
      return `${hint} Limits filtering to Front, Rear, or Side antenna signals (Side filters passing BSM cars while keeping front alerts responsive).`;
    }
    if (field === "Minimum Frequency") {
      return `${hint} Lower edge of the filtered K-band frequency window in MHz (23.900-24.250 GHz).`;
    }
    return `${hint} Upper edge of the filtered K-band frequency window in MHz (23.900-24.250 GHz).`;
  }

  return null;
}
