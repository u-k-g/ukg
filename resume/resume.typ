#set document(
  title: "Uzair Khan Ghori - Resume",
  author: "Uzair Khan Ghori",
)
#set page(
  paper: "us-letter",
  margin: 0.25in,
  fill: rgb("#F3F7F4"),
)
#set text(
  font: "New Computer Modern",
  size: 10pt,
  tracking: -0.02em,
  fill: rgb("#241523"),
  lang: "en",
  top-edge: "ascender",
  bottom-edge: "descender",
)
#set par(
  leading: 1.1pt,
  spacing: 0.4pt,
  first-line-indent: 0pt,
  justify: false,
)
#set block(above: 0pt, below: 0pt)
#show link: set text(fill: rgb("#1B7D50"))

#let accent = rgb("#1B7D50")
#let muted = rgb("#746C73")
#let border = rgb("#CBD5D1")
#let title-font = "Instrument Serif"

#let section-heading(title, struck-last: false) = block(
  width: 100%,
  inset: (bottom: 0.5pt),
  stroke: (bottom: 0.6pt + border),
  above: 5.5pt,
  below: 2.6pt,
)[
  #text(font: title-font, size: 12pt, fill: accent)[
    #if struck-last {
      let t = upper(title)
      let last = t.slice(t.len() - 1)
      let head = t.slice(0, t.len() - 1)
      [#head#strike(stroke: 0.65pt + accent)[#last]]
    } else {
      upper(title)
    }
  ]
]

#let entry(title, subtitle, date) = {
  let title-cell = if subtitle == none {
    [#text(font: title-font, size: 11.5pt, title)]
  } else {
    [#text(font: title-font, size: 11.5pt, title)#h(0.25em)#text(fill: muted)[|]#h(0.25em)#text(subtitle)]
  }
  block(width: 100%, inset: (left: 0.1in), above: 2.8pt, below: 0.9pt)[
    #title-cell#h(1fr)#strong(date)
  ]
}

#let project(title, url, date) = {
  block(width: 100%, inset: (left: 0.1in), above: 2.8pt, below: 0.9pt)[
    #link(url)[#text(font: title-font, size: 11.5pt, title)]#h(1fr)#strong(date)
  ]
}

#let detail(body) = {
  block(width: 100%, inset: (left: 0.12in), above: 0pt, below: 0.3pt)[
    #grid(
      columns: (auto, 1fr),
      column-gutter: 0.08in,
      align: (left + top, left + top),
      [#sym.bullet],
      body,
    )
  ]
}

#align(center)[
  #text(font: title-font, size: 25pt, fill: accent)[Uzair Khan Ghori]
  #v(-4.95pt)
  #text(size: 9.5pt)[
    #link("mailto:uzairghori@proton.me")[uzairghori\@proton.me]
    #h(0.25em)#text(fill: muted)[|]#h(0.25em)
    #link("https://ukg.one")[ukg.one]
    #h(0.25em)#text(fill: muted)[|]#h(0.25em)
    #link("https://github.com/u-k-g")[github.com/u-k-g]
    #h(0.25em)#text(fill: muted)[|]#h(0.25em)
    #link("https://x.com/uzairkghori")[x.com/uzairkghori]
  ]
]

#section-heading("Experience")
#entry("Blue Vigil", "Embedded Software", "Aug. 2025–Jan. 2027")
#detail[Developed and maintained embedded systems managing 400 V power flow over the tether between the ground station and aircraft.]
#detail[Wrote embedded C++ across Teensy, Raspberry Pi, AVR, and Cube.]
#detail[Designed device communications over RS-485, I2C, OneWire, and UDP.]
#detail[Built and maintained a modular multi-board firmware monorepo; led migrations to embedded Rust and NixOS.]
#detail[Developed #link("https://github.com/BlueVigil/beacon")[Beacon], a native desktop app for user-friendly Teensy flashing and interaction.]

#project("Aerial Path Generation for DroneForge", "https://github.com/u-k-g/drone-pathgen", "Jun. 2025")
#detail[Built a Python interface to GCopter for #link("https://thedroneforge.com/")[DroneForge], generating collision-free multicopter trajectories in 3D environments.]
#detail[Added voxel maps, safe-flight corridors, jerk-limited trajectories, and time/energy optimization.]

#project("VEX V5 Robotics Competition", "https://github.com/u-k-g/monte-carlo-localization", "2024–2025")
#detail[Developed autonomous motion and driver controls for a six-motor omni-wheel competition robot.]
#detail[Led a student team through robot design, construction, programming, testing, documentation, and competition strategy.]
#detail[Designed mechanisms in Fusion 360, integrated sensors and actuators, and iterated through field testing.]
#detail[Developed autonomous path planning and a 7,500-particle Monte Carlo localization filter using odometry and distance sensors.]

#section-heading("Projects")
#project("Modular Wearables", "https://github.com/u-k-g/pulse", "[WIP]")
#detail[Designed modular nRF52840 wearable and charging-dock PCBs with dual haptics and battery management.]

#project("Scab", "https://github.com/u-k-g/scab", "Jan. 2027")
#detail[Built a Blood embedded firmware framework with capability-based hardware, static tasks, and ownership-checked DMA.]

#project("Uniden R Series Tool", "https://r.ukg.one", "Dec. 2026–Jan. 2027")
#detail[Built a Blood WASM updater and configurator with a Cloudflare Worker firmware proxy and WebUSB/Web Serial bridge.]

#project("Cutter", "https://github.com/u-k-g/cutter", "Dec. 2026")
#detail[Designed a SolidCraft foam-roll cutter with 18 printed parts and a cam-actuated RP2040 and TMC2209 controller.]

#project("Contexts", "https://github.com/u-k-g/contexts", "Nov. 2026")
#detail[Built a single-file Nushell CLI for versioned agent context in SQLite with FTS5 search and AGENTS.md maps.]

#project("Anthracite", "https://github.com/u-k-g/anthracite", "Jul.–Nov. 2026")
#detail[Built a Python FreeCAD addon and CLI for agents to inspect, edit, and verify models through checked commands.]

#project("Stake Printer", "https://ttp.ukg.one", "Oct. 2026")
#detail[Built a SolidJS TSPL label editor with a Rust/WASM core, WebUSB printing, and offline support.]

#project("Voice-Driven Computer Use", "https://github.com/u-k-g/vacNAV", "Feb. 2024")
#detail[Built hands-free computer navigation for launching apps, searching the web, controlling media, and adjusting volume.]
#detail[Created LLM agents through Open Interpreter to interpret natural-language requests and execute multi-step actions.]
#detail[Published in February 2024, months before Anthropic and OpenAI publicly launched computer-use products.]

#project("3D Printers", "https://x.com/uzairkghori/status/1851831278523293983", "2023–2024")
#detail[Modified an Ender 3 for higher speed and performance through extensive mechanical and electrical changes.]
#detail[Modeled custom parts in Fusion 360 and configured Klipper for motion control, calibration, and print tuning.]

#section-heading("Open Source Contributions")
#project("PancakeSlicer - PR #187", "https://github.com/ZimengXiong/PancakeSlicer/pull/187", "Dec. 2026")
#detail[Fixed four UI bugs in the self-hosted slicer: blocked tabs, log jump, swap-locked filament, and hidden overrides.]

#project("PaperWM.spoon - PR #162", "https://github.com/mogenson/PaperWM.spoon/pull/162", "May 2026")
#detail[Added opt-in tiling for non-maximizable macOS windows while preserving defaults, with user-facing documentation.]

#project("avr-device - PR #259", "https://github.com/Rahix/avr-device/pull/259", "Jul. 2026")
#detail[Added AVR128DB32 support with vendor ATDF metadata, a Cargo feature, generated modules, re-exports, and documentation.]

#section-heading("Skills", struck-last: true)
#v(1.5pt)
#detail[the ability to figure out how to do anything.]
