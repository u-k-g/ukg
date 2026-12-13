import { labels, pairs } from "../schema.ts";

export const ALERT_RANGE_FT = labels("Auto", "1000ft", "2000ft", "2500ft", "3000ft");
export const ALERT_RANGE_M = labels("Auto", "300m", "600m", "760m", "900m");
export const ANTENNA_RX_TX = labels("Front Rx", "Front Tx", "Rear Rx", "Rear Tx");
export const BANDS_XK_XKKA = labels("X K", "X K Ka");
export const BRIGHTNESS_3 = pairs([4, "Bright"], [3, "Dim"], [2, "Dimmer"]);
export const BRIGHTNESS_5 = pairs(
  [4, "Bright"],
  [3, "Dim"],
  [2, "Dimmer"],
  [1, "Dark"],
  [0, "Off"],
);
export const BRIGHTNESS_AUTO_6 = pairs(
  [5, "Auto"],
  [4, "Bright"],
  [3, "Dim"],
  [2, "Dimmer"],
  [1, "Dark"],
  [0, "Off"],
);
export const COLORS_7 = pairs(
  [6, "Violet"],
  [5, "White"],
  [4, "Yellow"],
  [3, "Orange"],
  [2, "Green"],
  [1, "Blue"],
  [0, "Red"],
);
export const COLORS_7_ASC = labels("Violet", "White", "Yellow", "Orange", "Green", "Blue", "Red");
export const COLORS_9 = pairs(
  [8, "Violet"],
  [7, "White"],
  [6, "Yellow"],
  [5, "Orange"],
  [4, "Green"],
  [3, "Blue"],
  [2, "Red"],
  [1, "Arrow"],
  [0, "Signal"],
);
export const COLORS_9_ASC = labels(
  "Violet",
  "White",
  "Yellow",
  "Orange",
  "Green",
  "Blue",
  "Red",
  "Arrow",
  "Signal",
);
export const COLORS_SIGNAL_8 = pairs(
  [7, "Violet"],
  [6, "White"],
  [5, "Yellow"],
  [4, "Orange"],
  [3, "Green"],
  [2, "Blue"],
  [1, "Red"],
  [0, "Signal"],
);
export const DETECTION_MODES = labels("City", "Highway", "Advanced");
export const DETECTION_MODES_AUTO = labels("City", "Highway", "Advanced", "Auto City");
export const DISPLAY_COLORS = labels(
  "Blue",
  "Amber",
  "Green",
  "Pink",
  "Gray",
  "Red",
  "White",
  "Violet",
);
export const EVENING_TIMES = labels(
  "5:00pm",
  "5:15pm",
  "5:30pm",
  "5:45pm",
  "6:00pm",
  "6:15pm",
  "6:30pm",
  "6:45pm",
  "7:00pm",
  "7:15pm",
  "7:30pm",
  "7:45pm",
  "8:00pm",
);
export const FILTER_DIRECTIONS = labels("Front", "Rear", "Side");
export const GMT_OFFSETS = pairs(
  [-12, "-12"],
  [-11, "-11"],
  [-10, "-10"],
  [-9, "-9"],
  [-8, "-8"],
  [-7, "-7"],
  [-6, "-6"],
  [-5, "-5"],
  [-4, "-4"],
  [-3, "-3"],
  [-2, "-2"],
  [-1, "-1"],
  [0, "0"],
  [1, "1"],
  [2, "2"],
  [3, "3"],
  [4, "4"],
  [5, "5"],
  [6, "6"],
  [7, "7"],
  [8, "8"],
  [9, "9"],
  [10, "10"],
  [11, "11"],
  [12, "12"],
);
export const IDLE_READOUTS = pairs([1, "Mode"], [0, "Scan"], [2, "Time"]);
export const IDLE_READOUTS_ASC = labels("Mode", "Scan", "Time");
export const KA_NARROW_WIDE_SEG = pairs([1, "Narrow"], [0, "Wide"], [2, "Segmentation"]);
export const K_FILTER_MODES_3_5 = pairs(
  [8, "Level 0.5"],
  [9, "Level 1.0"],
  [10, "Level 1.5"],
  [11, "Level 2.0"],
  [12, "Level 2.5"],
  [13, "Level 3.0"],
  [14, "Level 3.5"],
  [1, "Weak"],
  [3, "Mute"],
  [7, "Off"],
);
export const K_FILTER_MODES_3_5_P = pairs(
  [8, "Level 0.5"],
  [9, "Level 1.0"],
  [10, "Level 1.5"],
  [11, "Level 2.0"],
  [12, "Level 2.5"],
  [13, "Level 3.0"],
  [14, "Level 3.5"],
  [1, "Weak"],
  [3, "Mute"],
  [4, "-P"],
  [7, "Off"],
);
export const K_FILTER_MODES_5 = pairs(
  [8, "Level 0.5"],
  [9, "Level 1.0"],
  [10, "Level 1.5"],
  [11, "Level 2.0"],
  [12, "Level 2.5"],
  [13, "Level 3.0"],
  [14, "Level 3.5"],
  [15, "Level 4.0"],
  [16, "Level 4.5"],
  [17, "Level 5.0"],
  [1, "Weak"],
  [2, "Max"],
  [3, "Mute"],
  [7, "Off"],
);
export const K_FILTER_MODES_8 = pairs(
  [8, "Level 0.5"],
  [9, "Level 1.0"],
  [10, "Level 1.5"],
  [11, "Level 2.0"],
  [12, "Level 2.5"],
  [13, "Level 3.0"],
  [14, "Level 3.5"],
  [15, "Level 4.0"],
  [16, "Level 4.5"],
  [17, "Level 5.0"],
  [18, "Level 5.5"],
  [19, "Level 6.0"],
  [20, "Level 6.5"],
  [21, "Level 7.0"],
  [22, "Level 7.5"],
  [23, "Level 8.0"],
  [1, "Weak"],
  [2, "Max"],
  [3, "Mute"],
  [7, "Off"],
);
export const K_NARROW_WIDE_EXT = labels("Narrow", "Wide", "Extended");
export const LEVEL_1_5 = pairs(
  [1, "Level 1"],
  [2, "Level 2"],
  [3, "Level 3"],
  [4, "Level 4"],
  [5, "Level 5"],
);
export const LEVEL_1_8 = pairs(
  [1, "Level 1"],
  [2, "Level 2"],
  [3, "Level 3"],
  [4, "Level 4"],
  [5, "Level 5"],
  [6, "Level 6"],
  [7, "Level 7"],
  [8, "Level 8"],
);
export const MENU_MODES = labels("Basic", "Expert");
export const MORNING_TIMES = labels(
  "5:30am",
  "5:45am",
  "6:00am",
  "6:15am",
  "6:30am",
  "6:45am",
  "7:00am",
  "7:15am",
  "7:30am",
);
export const OFF_LEVEL_1_5 = labels("Off", "Level 1", "Level 2", "Level 3", "Level 4", "Level 5");
export const OFF_LEVEL_1_8 = labels(
  "Off",
  "Level 1",
  "Level 2",
  "Level 3",
  "Level 4",
  "Level 5",
  "Level 6",
  "Level 7",
  "Level 8",
);
export const OFF_ON = labels("Off", "On");
export const OFF_ON_WEAK_MUTE = labels("Off", "On", "Weak", "Mute");
export const OFF_ON_ZERO_IS_ON = pairs([1, "Off"], [0, "On"]);
export const PERCENT_30_100 = labels("30%", "40%", "50%", "60%", "70%", "80%", "90%", "100%");
export const PERCENT_30_100_FROM_1 = pairs(
  [1, "30%"],
  [2, "40%"],
  [3, "50%"],
  [4, "60%"],
  [5, "70%"],
  [6, "80%"],
  [7, "90%"],
  [8, "100%"],
);
export const QUIET_RIDE_KMH = pairs(
  [0, "Off"],
  [10, "10km/h"],
  [20, "20km/h"],
  [30, "30km/h"],
  [40, "40km/h"],
  [50, "50km/h"],
  [60, "60km/h"],
  [70, "70km/h"],
  [80, "80km/h"],
  [90, "90km/h"],
  [100, "100km/h"],
  [110, "110km/h"],
  [120, "120km/h"],
  [130, "130km/h"],
  [140, "140km/h"],
);
export const QUIET_RIDE_MPH = pairs(
  [0, "Off"],
  [5, "5mph"],
  [10, "10mph"],
  [15, "15mph"],
  [20, "20mph"],
  [25, "25mph"],
  [30, "30mph"],
  [35, "35mph"],
  [40, "40mph"],
  [45, "45mph"],
  [50, "50mph"],
  [55, "55mph"],
  [60, "60mph"],
  [65, "65mph"],
  [70, "70mph"],
  [75, "75mph"],
  [80, "80mph"],
  [85, "85mph"],
  [90, "90mph"],
);
export const RATIOS_1750_250 = pairs(
  [1, "1750/250"],
  [2, "1700/300"],
  [3, "1650/350"],
  [4, "1600/400"],
  [5, "1550/450"],
  [6, "1500/500"],
  [7, "1450/550"],
  [8, "1400/600"],
  [9, "1350/650"],
  [10, "1300/700"],
  [11, "1250/750"],
  [12, "1200/800"],
  [13, "1150/850"],
  [14, "1100/900"],
  [15, "1050/950"],
  [16, "1000/1000"],
  [17, "950/1050"],
  [18, "900/1100"],
  [19, "850/1150"],
  [20, "800/1200"],
  [21, "750/1250"],
  [22, "700/1300"],
  [23, "650/1350"],
  [24, "600/1400"],
  [25, "550/1450"],
  [26, "500/1500"],
  [27, "450/1550"],
  [28, "400/1600"],
  [29, "350/1650"],
  [30, "300/1700"],
  [31, "250/1750"],
);
export const SIGNAL_MRCD_KA = labels("Signal", "MRCD Ka", "Ka MRCD");
export const SPEED_10_100_KMH = pairs(
  [10, "10km/h"],
  [20, "20km/h"],
  [30, "30km/h"],
  [40, "40km/h"],
  [50, "50km/h"],
  [60, "60km/h"],
  [70, "70km/h"],
  [80, "80km/h"],
  [90, "90km/h"],
  [100, "100km/h"],
);
export const SPEED_10_60_MPH = pairs(
  [10, "10mph"],
  [15, "15mph"],
  [20, "20mph"],
  [25, "25mph"],
  [30, "30mph"],
  [35, "35mph"],
  [40, "40mph"],
  [45, "45mph"],
  [50, "50mph"],
  [55, "55mph"],
  [60, "60mph"],
);
export const SPEED_50_100_MPH = pairs(
  [0, "Off"],
  [50, "50mph"],
  [55, "55mph"],
  [60, "60mph"],
  [65, "65mph"],
  [70, "70mph"],
  [75, "75mph"],
  [80, "80mph"],
  [85, "85mph"],
  [90, "90mph"],
  [95, "95mph"],
  [100, "100mph"],
);
export const SPEED_50_85_MPH = pairs(
  [0, "Off"],
  [50, "50mph"],
  [55, "55mph"],
  [60, "60mph"],
  [65, "65mph"],
  [70, "70mph"],
  [75, "75mph"],
  [80, "80mph"],
  [85, "85mph"],
);
export const SPEED_80_140_KMH = pairs(
  [0, "Off"],
  [80, "80km/h"],
  [90, "90km/h"],
  [100, "100km/h"],
  [110, "110km/h"],
  [120, "120km/h"],
  [130, "130km/h"],
  [140, "140km/h"],
);
export const SPEED_80_160_KMH = pairs(
  [0, "Off"],
  [80, "80km/h"],
  [90, "90km/h"],
  [100, "100km/h"],
  [110, "110km/h"],
  [120, "120km/h"],
  [130, "130km/h"],
  [140, "140km/h"],
  [150, "150km/h"],
  [160, "160km/h"],
);
export const SPEED_UNITS = pairs([1, "mph"], [0, "km/h"]);
export const STATUS_READOUTS = pairs(
  [1, "Elevation"],
  [2, "Voltage"],
  [3, "Compass"],
  [4, "Speed"],
  [5, "Speed + Compass"],
);
export const TIME_SENSOR = labels("Time", "Sensor");
export const TONE_1_12 = pairs(
  [1, "Tone 1"],
  [2, "Tone 2"],
  [3, "Tone 3"],
  [4, "Tone 4"],
  [5, "Tone 5"],
  [6, "Tone 6"],
  [7, "Tone 7"],
  [8, "Tone 8"],
  [9, "Tone 9"],
  [10, "Tone 10"],
  [11, "Tone 11"],
  [12, "Tone 12"],
);
export const TONE_1_5_OFF = pairs(
  [6, "Off"],
  [1, "Tone 1"],
  [2, "Tone 2"],
  [3, "Tone 3"],
  [4, "Tone 4"],
  [5, "Tone 5"],
);
export const TYPE_1_2 = pairs([1, "Type 1"], [0, "Type 2"]);
export const VOLUME_0_7 = labels(
  "Volume 0",
  "Volume 1",
  "Volume 2",
  "Volume 3",
  "Volume 4",
  "Volume 5",
  "Volume 6",
  "Volume 7",
);
export const VOLUME_0_8 = labels(
  "Volume 0",
  "Volume 1",
  "Volume 2",
  "Volume 3",
  "Volume 4",
  "Volume 5",
  "Volume 6",
  "Volume 7",
  "Volume 8",
);
