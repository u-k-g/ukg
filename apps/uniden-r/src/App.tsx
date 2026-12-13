import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { applyPreset, getPresetsForSchema, type SettingsPreset } from "./presets";
import { type DeviceInfo, type FlashProgress, UnidenProtocol } from "./protocol";
import { getSchemaByName, SCHEMAS, schemaForDevice, type SchemaMatch } from "./models.ts";
import { type Schema, type Setting, type Tab, TABS } from "./schema.ts";
import {
  createDefaultValues,
  decodeNvToSettings,
  encodeSettingsToNv,
  getActiveOptions,
} from "./settings-codec.ts";
import {
  hasWebSerial,
  hasWebUsb,
  requestWebSerialTransport,
  requestWebUsbTransport,
  type SerialTransport,
} from "./transport";
import {
  buildUsetFile,
  type FirmwareBlock,
  FW_KIND,
  parseFirmwareBin,
  parseUsetFile,
  wasm,
} from "./wasm";
import { extractBinFromZip } from "./zip";

type MainTab = "update" | "settings" | "wifi" | "log";

const DOWNLOAD_SLUGS = ["R8W", "R8", "R4W", "R4", "R7", "R3", "R1"] as const;
const LATEST_SCHEMA_BY_SLUG: Record<string, string> = {
  R1: "R1_v160",
  R3: "R3_v161",
  R4: "R4_v142",
  R4W: "R4W_v127",
  R7: "R7_v151",
  R8: "R8_v144",
  R8W: "R8W_v142",
};

function displayNameForSlug(slug: string): string {
  if (slug === "R4W") return "R4w";
  if (slug === "R8W") return "R8w";
  return slug;
}

const MODE_STORAGE_KEY = "uniden_r_transport_mode";
const MODEL_STORAGE_KEY = "uniden_r_last_model";

function loadSavedModelSlug(): string {
  try {
    const saved = localStorage.getItem(MODEL_STORAGE_KEY);
    if (saved && DOWNLOAD_SLUGS.includes(saved as (typeof DOWNLOAD_SLUGS)[number])) {
      return saved;
    }
  } catch {
    // Ignore storage access errors
  }
  return "R7";
}

function saveModelSlug(slug: string): void {
  try {
    localStorage.setItem(MODEL_STORAGE_KEY, slug);
  } catch {
    // Ignore storage access errors
  }
}

function detectBrowserTimezone(): { gmt: number; dstOn: boolean; label: string } {
  const now = new Date();
  const jan = new Date(now.getFullYear(), 0, 1).getTimezoneOffset();
  const jul = new Date(now.getFullYear(), 6, 1).getTimezoneOffset();
  const stdOffsetMin = Math.max(jan, jul);
  const dstOn = now.getTimezoneOffset() < stdOffsetMin;
  const gmt = Math.max(-12, Math.min(12, Math.round(-stdOffsetMin / 60)));
  const sign = gmt >= 0 ? `+${gmt}` : String(gmt);
  return { gmt, dstOn, label: `GMT${sign}, DST ${dstOn ? "On" : "Off"}` };
}

function applyBrowserTimezone(schema: Schema, values: number[]): number[] {
  const tz = detectBrowserTimezone();
  const next = values.slice();
  const gmt = schema.settings.findIndex((s) => s.name === "GMT");
  if (gmt >= 0) next[gmt] = tz.gmt;
  const dst = schema.settings.findIndex((s) => s.name === "DST");
  if (dst >= 0) next[dst] = tz.dstOn ? 0 : 1;
  return next;
}

function unsupportedMessage(match: SchemaMatch, modelName: string): string {
  if (match.ok) return "";
  if (match.reason === "old-firmware") {
    const v = (match.schema.version / 100).toFixed(2);
    return `Update ${modelName} to firmware ${v} or newer to edit settings.`;
  }
  return `Settings for ${modelName} are not supported.`;
}

function detectDefaultConnectMode(): "webusb" | "webserial" {
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    if (saved === "webusb" && hasWebUsb()) return "webusb";
    if (saved === "webserial" && hasWebSerial()) return "webserial";
  } catch {
    // Ignore storage access errors
  }
  if (!hasWebSerial()) return "webusb";
  if (!hasWebUsb()) return "webserial";
  const ua = typeof navigator !== "undefined" ? navigator.userAgent.toLowerCase() : "";
  if (ua.includes("android")) return "webusb";
  // Linux and Windows kernels usually bind cp210x / cdc_acm automatically
  if (ua.includes("linux") || ua.includes("windows")) return "webserial";
  // Clean macOS has no built-in CP210x driver, so WebUSB works driverlessly
  return "webusb";
}

interface VersionSummary {
  ui: number | null;
  dsp: number | null;
  gps: number | null;
  db: number | null;
  sound: number | null;
  ble: number | null;
}

function formatNum(v: number | null): string {
  if (v === null) return "---";
  return String(v);
}

function formatSlashDate(d: number | null): string {
  if (d === null) return "----/--/--";
  const s = String(d);
  if (s.length === 8) return `${s.slice(0, 4)}/${s.slice(4, 6)}/${s.slice(6, 8)}`;
  return s;
}

function detectorImageFor(modelNameOrSchema: string): string {
  const s = modelNameOrSchema.toUpperCase();
  if (s.startsWith("R1")) return "/detectors/r1.webp";
  if (s.startsWith("R3")) return "/detectors/r3.webp";
  if (s.startsWith("R4")) return "/detectors/r4.webp";
  if (s.startsWith("R7")) return "/detectors/r7.webp";
  return "/detectors/r8.webp";
}

function summarizeBlocks(blocks: FirmwareBlock[]): VersionSummary {
  const out: VersionSummary = {
    ui: null,
    dsp: null,
    gps: null,
    db: null,
    sound: null,
    ble: null,
  };
  for (const b of blocks) {
    if (
      (b.kind === FW_KIND.UI_LEGACY || b.kind === FW_KIND.ST_UI || b.kind === FW_KIND.N2_UI) &&
      out.ui === null
    ) {
      out.ui = b.version;
    } else if (
      (b.kind === FW_KIND.DSP_LEGACY ||
        b.kind === FW_KIND.ST_DSP ||
        b.kind === FW_KIND.N2_DSP ||
        b.kind === FW_KIND.N3_DSP) &&
      out.dsp === null
    ) {
      out.dsp = b.version;
    } else if (
      (b.kind === FW_KIND.GPS_LEGACY ||
        b.kind === FW_KIND.ST_GPS ||
        b.kind === FW_KIND.N2_GPS ||
        b.kind === FW_KIND.N3_GPS) &&
      out.gps === null
    ) {
      out.gps = b.version;
    } else if (
      (b.kind === FW_KIND.GPSDB_LEGACY || b.kind === FW_KIND.GPSDB_AES) &&
      out.db === null
    ) {
      out.db = b.version;
    } else if (
      (b.kind === FW_KIND.SOUND_LEGACY ||
        b.kind === FW_KIND.ST_SOUND ||
        b.kind === FW_KIND.SU_SOUND) &&
      out.sound === null
    ) {
      out.sound = b.version;
    } else if (b.kind === FW_KIND.BLE && out.ble === null) {
      out.ble = b.version;
    }
  }
  return out;
}

export function App() {
  const [mainTab, setMainTab] = createSignal<MainTab>("update");
  const [busy, setBusy] = createSignal(false);
  const [checkingLatest, setCheckingLatest] = createSignal(false);
  const [statusMsg, setStatusMsg] = createSignal(
    "Plug in your Uniden R Series detector and click Connect.",
  );
  const [errorMsg, setErrorMsg] = createSignal<string | null>(null);
  const [logs, setLogs] = createSignal<string[]>([]);

  let transport: SerialTransport | null = null;
  let proto: UnidenProtocol | null = null;

  const [connectedLabel, setConnectedLabel] = createSignal<string | null>(null);
  const [deviceInfo, setDeviceInfo] = createSignal<DeviceInfo | null>(null);
  const [connectMode, setConnectMode] = createSignal<"webusb" | "webserial">(
    detectDefaultConnectMode(),
  );
  const [connectMenuOpen, setConnectMenuOpen] = createSignal(false);
  let splitBtnRef: HTMLDivElement | undefined;

  const handleDocClick = (e: MouseEvent) => {
    if (connectMenuOpen() && splitBtnRef && !splitBtnRef.contains(e.target as Node)) {
      setConnectMenuOpen(false);
    }
  };
  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && connectMenuOpen()) setConnectMenuOpen(false);
  };
  if (typeof document !== "undefined") {
    document.addEventListener("mousedown", handleDocClick);
    document.addEventListener("keydown", handleKeyDown);
  }

  const initialSlug = loadSavedModelSlug();
  const initialSchemaName = LATEST_SCHEMA_BY_SLUG[initialSlug] ?? "R7_v151";
  const initialSchema = getSchemaByName(initialSchemaName) ?? SCHEMAS[0];

  const buildInitialOfflineSettings = (
    sc: Schema,
    scName: string,
    useAutoTz: boolean,
  ): { values: number[]; presetId: string } => {
    const presets = getPresetsForSchema(scName);
    const defaultPreset = presets[0];
    let vals = createDefaultValues(sc);
    let presetId = "";
    if (defaultPreset) {
      vals = applyPreset(sc, vals, defaultPreset).next;
      presetId = defaultPreset.id;
    }
    if (useAutoTz) {
      vals = applyBrowserTimezone(sc, vals);
    }
    return { values: vals, presetId };
  };

  const initialOffline = buildInitialOfflineSettings(initialSchema, initialSchemaName, true);

  // Settings state
  const [schemaName, setSchemaName] = createSignal<string>(initialSchemaName);
  const activeSchema = createMemo<Schema>(() => getSchemaByName(schemaName()) ?? SCHEMAS[0]);
  const [settingsUnsupported, setSettingsUnsupported] = createSignal<string | null>(null);
  const [autoTimezone, setAutoTimezone] = createSignal<boolean>(true);
  const browserTz = detectBrowserTimezone();
  const [settingsValues, setSettingsValues] = createSignal<number[]>(initialOffline.values);
  const [deviceSettingsValues, setDeviceSettingsValues] = createSignal<number[] | null>(null);
  const [origNvBytes, setOrigNvBytes] = createSignal<Uint8Array | undefined>(undefined);
  const [settingsTab, setSettingsTab] = createSignal<Tab>("user");
  const [searchQuery, setSearchQuery] = createSignal<string>("");
  const [selectedPresetId, setSelectedPresetId] = createSignal<string>(initialOffline.presetId);

  // Firmware state
  const [fwSlug, setFwSlug] = createSignal<string>(initialSlug);
  const [fwFileName, setFwFileName] = createSignal<string | null>(null);
  const [fwBinBytes, setFwBinBytes] = createSignal<Uint8Array | null>(null);
  const [fwBlocks, setFwBlocks] = createSignal<FirmwareBlock[]>([]);
  const [latestSummary, setLatestSummary] = createSignal<VersionSummary>({
    ui: null,
    dsp: null,
    gps: null,
    db: null,
    sound: null,
    ble: null,
  });
  const [selectedBlocks, setSelectedBlocks] = createSignal<Record<number, boolean>>({});
  const [flashProgress, setFlashProgress] = createSignal<FlashProgress | null>(null);

  // Wi-Fi state
  const [wifiCurrent, setWifiCurrent] = createSignal<string>("");
  const [wifiSsid, setWifiSsid] = createSignal<string>("");
  const [wifiPass, setWifiPass] = createSignal<string>("");
  const [showPass, setShowPass] = createSignal<boolean>(false);

  const log = (msg: string) => {
    const ts = new Date().toISOString().slice(11, 19);
    setLogs((prev) => [...prev.slice(-200), `[${ts}] ${msg}`]);
  };

  const runAction = async (label: string, fn: () => Promise<void>) => {
    if (busy()) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(label);
    log(label);
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      setStatusMsg(`Error: ${msg}`);
      log(`ERROR: ${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const revealLatestSequentially = async (summary: VersionSummary) => {
    const empty: VersionSummary = {
      ui: null,
      dsp: null,
      gps: null,
      db: null,
      sound: null,
      ble: null,
    };
    setLatestSummary(empty);
    const keys: (keyof VersionSummary)[] = ["ui", "dsp", "gps", "db", "sound", "ble"];
    let cur = { ...empty };
    for (const k of keys) {
      if (summary[k] !== null) {
        cur = { ...cur, [k]: summary[k] };
        setLatestSummary(cur);
        await new Promise((r) => setTimeout(r, 75));
      }
    }
  };

  const loadFirmwareBytes = async (name: string, bytes: Uint8Array) => {
    let binBytes = bytes;
    let binName = name;
    if (name.toLowerCase().endsWith(".zip")) {
      const extracted = await extractBinFromZip(bytes);
      binBytes = extracted.data;
      binName = extracted.name;
    }
    const blocks = parseFirmwareBin(binBytes);
    setFwFileName(binName);
    setFwBinBytes(binBytes);
    setFwBlocks(blocks);
    const sel: Record<number, boolean> = {};
    blocks.forEach((_, idx) => {
      sel[idx] = true;
    });
    setSelectedBlocks(sel);
    const summary = summarizeBlocks(blocks);
    await revealLatestSequentially(summary);
    log(`Loaded ${binName}: ${blocks.length} block(s), ${binBytes.length.toLocaleString()} bytes.`);
  };

  const fetchLatestForSlug = async (slug: string) => {
    setCheckingLatest(true);
    try {
      log(`Checking Uniden for latest ${slug} release...`);
      const metaRes = await fetch(`/api/uniden/latest?model=${encodeURIComponent(slug)}`);
      const meta = (await metaRes.json()) as {
        filename?: string;
        date?: string;
        downloadUrl?: string;
        error?: string;
      };
      if (!metaRes.ok || !meta.downloadUrl || !meta.filename) {
        throw new Error(meta.error ?? `Lookup failed (HTTP ${metaRes.status})`);
      }
      log(`Downloading ${meta.filename}...`);
      const zipRes = await fetch(meta.downloadUrl);
      if (!zipRes.ok) {
        throw new Error(`Download failed (HTTP ${zipRes.status})`);
      }
      const zipBytes = new Uint8Array(await zipRes.arrayBuffer());
      await loadFirmwareBytes(meta.filename, zipBytes);
    } finally {
      setCheckingLatest(false);
    }
  };

  const disconnect = async () => {
    if (transport) {
      try {
        await transport.close();
      } catch {
        // Ignore close errors
      }
      transport = null;
      proto = null;
    }
    setConnectedLabel(null);
    setDeviceInfo(null);
    setSettingsUnsupported(null);
    setDeviceSettingsValues(null);
    setStatusMsg("Disconnected.");
    log("Disconnected.");
  };

  onCleanup(() => {
    if (typeof document !== "undefined") {
      document.removeEventListener("mousedown", handleDocClick);
      document.removeEventListener("keydown", handleKeyDown);
    }
    void disconnect();
  });

  const connectWith = async (mode: "webusb" | "webserial") => {
    await runAction(
      `Connecting via ${mode === "webusb" ? "WebUSB" : "Web Serial"}...`,
      async () => {
        await disconnect();
        const t =
          mode === "webusb" ? await requestWebUsbTransport() : await requestWebSerialTransport();
        const p = new UnidenProtocol(t);
        log(`Selected ${t.label}, waiting for detector handshake...`);
        try {
          await p.enterDownloadMode(4000);
        } catch (err) {
          await t.close().catch(() => {});
          const msg = err instanceof Error ? err.message : String(err);
          if (mode === "webusb" && hasWebSerial() && msg.includes("could not claim interface")) {
            setConnectMode("webserial");
            try {
              localStorage.setItem(MODE_STORAGE_KEY, "webserial");
            } catch {
              // Ignore
            }
            throw new Error(
              "OS serial driver owns this port. Switched Connect to Web Serial. Click Connect again.",
            );
          }
          throw err;
        }
        try {
          localStorage.setItem(MODE_STORAGE_KEY, mode);
        } catch {
          // Ignore
        }
        transport = t;
        proto = p;
        setConnectedLabel(t.label);
        setStatusMsg("Reading detector versions...");

        // Progressive number-by-number version readout
        const info = await p.readDeviceInfo((partial) => {
          setDeviceInfo(partial);
        }, log);

        if (!info.supportsWifi && mainTab() === "wifi") {
          setMainTab("update");
        }

        const applyLoaded = (sc: Schema, vals: number[]) =>
          autoTimezone() ? applyBrowserTimezone(sc, vals) : vals;

        const matched = schemaForDevice(info.modelId, info.versionUi);
        setSettingsUnsupported(matched.ok ? null : unsupportedMessage(matched, info.modelName));
        if (matched.ok) {
          setSchemaName(matched.schema.name);
          setSettingsValues(applyLoaded(matched.schema, createDefaultValues(matched.schema)));
          log(`Matched schema ${matched.schema.name} (${matched.schema.nvLen}B).`);
        } else {
          log(unsupportedMessage(matched, info.modelName));
        }

        // Read user settings from detector
        if (matched.ok) {
          try {
            const nv = await p.readUserSettings();
            setOrigNvBytes(nv);
            const decoded = decodeNvToSettings(matched.schema, nv);
            setDeviceSettingsValues(decoded);
            setSettingsValues(applyLoaded(matched.schema, decoded));
            setSelectedPresetId("");
            log(`Loaded ${nv.length} bytes of user settings.`);
          } catch (err) {
            log(
              `Could not auto-read user settings: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }

        // Automatically fetch latest Uniden release for the connected model
        const upperSlug = info.fwSlug.toUpperCase();
        if (upperSlug && DOWNLOAD_SLUGS.includes(upperSlug as (typeof DOWNLOAD_SLUGS)[number])) {
          setFwSlug(upperSlug);
          saveModelSlug(upperSlug);
          setStatusMsg(
            `Connected to Uniden ${info.modelName}. Fetching latest ${upperSlug} release...`,
          );
          try {
            await fetchLatestForSlug(upperSlug);
          } catch (err) {
            log(`Latest release check failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }

        setStatusMsg(`Connected to Uniden ${info.modelName}.`);
      },
    );
  };

  const switchOfflineSchema = (name: string) => {
    setSchemaName(name);
    const sc = getSchemaByName(name);
    if (sc) {
      setOrigNvBytes(undefined);
      setDeviceSettingsValues(null);
      const init = buildInitialOfflineSettings(sc, name, autoTimezone());
      setSettingsValues(init.values);
      setSelectedPresetId(init.presetId);
      const slug = name.split("_")[0].replace("NZ", "");
      if (DOWNLOAD_SLUGS.includes(slug as (typeof DOWNLOAD_SLUGS)[number])) {
        setFwSlug(slug);
      }
    }
  };

  const selectOfflineModel = (slug: string) => {
    setFwSlug(slug);
    saveModelSlug(slug);
    const matchedSchema = LATEST_SCHEMA_BY_SLUG[slug];
    if (matchedSchema) {
      switchOfflineSchema(matchedSchema);
    }
  };

  const updateSetting = (menuIdx: number, newVal: number) => {
    const sc = activeSchema();
    const menu = sc.settings[menuIdx];
    if (menu && (menu.name === "GMT" || menu.name === "DST") && autoTimezone()) {
      setAutoTimezone(false);
    }
    setSelectedPresetId("custom");
    setSettingsValues((prev) => {
      const next = prev.slice();
      const oldVal = next[menuIdx];
      next[menuIdx] = newVal;

      if (menu && (menu.name === "Unit" || menu.name === "Speed Unit") && oldVal !== newVal) {
        const unitOpts = getActiveOptions(sc, menu, next);
        const valIdx = unitOpts.values.indexOf(newVal);
        const toMetric = valIdx >= 0 && unitOpts.labels[valIdx].toLowerCase().includes("km");
        sc.settings.forEach((m, i) => {
          if (m.unit !== "speed") return;
          const cur = next[i];
          const converted = toMetric ? wasm.mph_to_kmph(cur) : wasm.kmph_to_mph(cur);
          const opts = getActiveOptions(sc, m, next);
          if (opts.values.includes(converted)) {
            next[i] = converted;
          } else if (opts.values.length > 0) {
            let best = opts.values[0];
            for (const v of opts.values) {
              if (Math.abs(v - converted) < Math.abs(best - converted)) best = v;
            }
            next[i] = best;
          }
        });
      }
      return next;
    });
  };

  const revertSetting = (menuIdx: number) => {
    const dev = deviceSettingsValues();
    if (!dev) return;
    const menu = activeSchema().settings[menuIdx];
    if (menu && (menu.name === "GMT" || menu.name === "DST") && autoTimezone()) {
      setAutoTimezone(false);
    }
    setSettingsValues((prev) => {
      const next = prev.slice();
      next[menuIdx] = dev[menuIdx];
      return next;
    });
  };

  const loadSettingsFromDetector = async () => {
    if (!proto) return;
    await runAction("Reading user settings from detector...", async () => {
      const nv = await proto!.readUserSettings();
      setOrigNvBytes(nv);
      const sc = activeSchema();
      const decoded = decodeNvToSettings(sc, nv);
      setDeviceSettingsValues(decoded);
      setSettingsValues(decoded);
      setSelectedPresetId("");
      setStatusMsg(`Loaded ${nv.length} NV bytes from ${heroModelName()}.`);
    });
  };

  const saveSettingsToDetector = async () => {
    if (!proto) return;
    await runAction(`Writing user settings to ${heroModelName()}...`, async () => {
      const sc = activeSchema();
      const nv = encodeSettingsToNv(sc, settingsValues(), origNvBytes());
      await proto!.writeUserSettings(nv);
      setOrigNvBytes(nv);
      const written = decodeNvToSettings(sc, nv);
      setDeviceSettingsValues(written);
      setSettingsValues(written);
      setStatusMsg(`Wrote ${nv.length} NV bytes to ${heroModelName()}.`);
    });
  };

  const importSettingsBin = async (file: File) => {
    await runAction(`Importing ${file.name}...`, async () => {
      const raw = new Uint8Array(await file.arrayBuffer());
      const parsed = parseUsetFile(raw);
      const matched = schemaForDevice(parsed.modelId, parsed.versionUi);
      if (!matched.ok) {
        const name = `model 0x${parsed.modelId.toString(16)}`;
        throw new Error(`${file.name}: ${unsupportedMessage(matched, name)}`);
      }
      setSchemaName(matched.schema.name);
      const sc = matched.schema;
      const padded = new Uint8Array(sc.nvLen);
      padded.fill(0xff);
      padded.set(parsed.nvData.subarray(0, Math.min(parsed.nvData.length, sc.nvLen)));
      if (!deviceSettingsValues()) {
        setOrigNvBytes(padded);
      }
      const decoded = decodeNvToSettings(sc, padded);
      setSettingsValues(autoTimezone() ? applyBrowserTimezone(sc, decoded) : decoded);
      setSelectedPresetId("custom");
      setStatusMsg(`Imported ${file.name}.`);
    });
  };

  const exportSettingsBin = () => {
    const sc = activeSchema();
    const nv = encodeSettingsToNv(sc, settingsValues(), origNvBytes());
    const info = deviceInfo();
    const bin = buildUsetFile(info?.modelId ?? 0x07, info?.versionUi ?? sc.version, nv);
    const blob = new Blob([bin.buffer as ArrayBuffer], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${schemaName()}_settings.bin`;
    a.click();
    URL.revokeObjectURL(url);
    log(`Exported ${a.download} (${bin.length} bytes).`);
  };

  const flashSelectedFirmware = async () => {
    if (!proto || !deviceInfo() || !fwBinBytes()) return;
    const blocks = fwBlocks().filter((_, idx) => selectedBlocks()[idx]);
    if (blocks.length === 0) {
      setErrorMsg("Select at least one firmware block to flash.");
      return;
    }
    await runAction(
      `Flashing ${blocks.length} block(s) to ${deviceInfo()!.modelName}...`,
      async () => {
        for (const blk of blocks) {
          log(`Flashing ${blk.label} (${blk.length.toLocaleString()} bytes)...`);
          await proto!.flashFirmwareBlock(fwBinBytes()!, blk, deviceInfo()!, (p) => {
            setFlashProgress(p);
          });
          log(`Finished ${blk.label}.`);
        }
        setFlashProgress(null);
        setStatusMsg("Update complete. Re-reading versions...");
        const refreshed = await proto!.readDeviceInfo((partial) => setDeviceInfo(partial), log);
        setStatusMsg(`Update complete on Uniden ${refreshed.modelName}.`);
      },
    );
  };

  const readWifi = async () => {
    if (!proto) return;
    await runAction("Reading Wi-Fi info...", async () => {
      const info = await proto!.readWifiInfo();
      setWifiCurrent(info);
      setStatusMsg("Read Wi-Fi info from detector.");
    });
  };

  const saveWifi = async () => {
    if (!proto) return;
    await runAction("Writing Wi-Fi credentials...", async () => {
      await proto!.writeWifiInfo(wifiSsid(), wifiPass());
      setStatusMsg("Saved Wi-Fi credentials to detector.");
    });
  };

  const availablePresets = createMemo(() => getPresetsForSchema(schemaName()));

  const handleApplyPreset = (preset: SettingsPreset) => {
    const sc = activeSchema();
    const base = deviceSettingsValues() ?? createDefaultValues(sc);
    const { next, appliedCount } = applyPreset(sc, base, preset);
    setSettingsValues(autoTimezone() ? applyBrowserTimezone(sc, next) : next);
    setStatusMsg(
      `Loaded "${preset.label}" (${appliedCount} settings). Click Write to ${heroModelName()} or Export to persist.`,
    );
    log(`Loaded preset "${preset.label}" (${appliedCount} settings).`);
  };

  const isSettingModified = (menuIdx: number): boolean => {
    const dev = deviceSettingsValues();
    if (!dev) return false;
    return settingsValues()[menuIdx] !== dev[menuIdx];
  };

  const modifiedCount = createMemo(() => {
    const dev = deviceSettingsValues();
    if (!dev) return 0;
    const vals = settingsValues();
    let count = 0;
    activeSchema().settings.forEach((_, i) => {
      if (vals[i] !== dev[i]) count++;
    });
    return count;
  });

  const modifiedCountForTab = (tabId: Tab): number => {
    const dev = deviceSettingsValues();
    if (!dev) return 0;
    const vals = settingsValues();
    let count = 0;
    activeSchema().settings.forEach((m, i) => {
      if (m.tab === tabId && vals[i] !== dev[i]) count++;
    });
    return count;
  };

  const formatSettingLabel = (sc: Schema, menu: Setting, vals: number[], val: number): string => {
    const opts = getActiveOptions(sc, menu, vals);
    const idx = opts.values.indexOf(val);
    return idx >= 0 ? (opts.labels[idx] ?? String(val)) : String(val);
  };

  const toggleAutoTimezone = (enabled: boolean) => {
    setAutoTimezone(enabled);
    if (enabled) {
      setSettingsValues((prev) => applyBrowserTimezone(activeSchema(), prev));
    }
  };

  const hasTimezoneMenu = createMemo(() => activeSchema().settings.some((m) => m.name === "GMT"));

  const visibleMenus = createMemo(() => {
    const sc = activeSchema();
    const tab = settingsTab();
    const q = searchQuery().trim().toLowerCase();
    return sc.settings
      .map((setting, index) => ({ setting, index }))
      .filter(({ setting: m }) => {
        if (q) {
          return m.name.toLowerCase().includes(q) || m.description.toLowerCase().includes(q);
        }
        return m.tab === tab;
      });
  });

  const hasGps = createMemo(() => !deviceInfo() || deviceInfo()!.modelId !== 0x01);
  const hasBle = createMemo(() => deviceInfo()?.supportsBt ?? false);

  const heroImage = createMemo(() => detectorImageFor(deviceInfo()?.modelName ?? fwSlug()));
  const heroModelName = createMemo(() => deviceInfo()?.modelName ?? displayNameForSlug(fwSlug()));

  return (
    <div class="shell">
      <header class="topbar">
        <div class="brand">
          <h1>Uniden R Series Tool</h1>
          <span class="brand-domain">r.ukg.one</span>
        </div>
        <div class="actions">
          <div
            class="split-btn"
            ref={(el) => {
              splitBtnRef = el;
            }}
          >
            <button
              class={`${connectedLabel() ? "" : "primary "}split-btn-main`}
              disabled={busy() || (connectMode() === "webusb" ? !hasWebUsb() : !hasWebSerial())}
              onClick={() => void connectWith(connectMode())}
            >
              {connectedLabel() ? "Reconnect" : "Connect"}
            </button>
            <button
              class={`${connectedLabel() ? "" : "primary "}split-btn-toggle`}
              type="button"
              aria-label="Connection options"
              aria-expanded={connectMenuOpen()}
              disabled={busy()}
              onClick={() => setConnectMenuOpen((v) => !v)}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path
                  d="M2.5 4.25L6 7.75L9.5 4.25"
                  stroke="currentColor"
                  stroke-width="1.75"
                  stroke-linecap="square"
                />
              </svg>
            </button>
            <Show when={connectMenuOpen()}>
              <div class="split-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasWebUsb()}
                  onClick={() => {
                    setConnectMode("webusb");
                    setConnectMenuOpen(false);
                    void connectWith("webusb");
                  }}
                >
                  <span>WebUSB</span>
                  <Show when={connectMode() === "webusb"}>
                    <span class="mono muted">default</span>
                  </Show>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!hasWebSerial()}
                  onClick={() => {
                    setConnectMode("webserial");
                    setConnectMenuOpen(false);
                    void connectWith("webserial");
                  }}
                >
                  <span>Web Serial</span>
                  <Show when={connectMode() === "webserial"}>
                    <span class="mono muted">default</span>
                  </Show>
                </button>
                <Show when={connectedLabel()}>
                  <button
                    type="button"
                    role="menuitem"
                    class="danger-item"
                    onClick={() => {
                      setConnectMenuOpen(false);
                      void disconnect();
                    }}
                  >
                    <span>Disconnect</span>
                  </button>
                </Show>
              </div>
            </Show>
          </div>
        </div>
      </header>

      <section class="hero-card" aria-label="Detector overview">
        <div class="detector-stage">
          <img
            class={`detector-img ${connectedLabel() ? "" : "dimmed"}`}
            src={heroImage()}
            alt={`Uniden ${deviceInfo()?.modelName ?? schemaName().split("_")[0]}`}
            width="210"
            height="140"
          />
        </div>

        <div class="hero-info">
          <div class="hero-head">
            <div class="hero-title">
              <h2>Uniden {heroModelName()}</h2>
              <Show when={checkingLatest()}>
                <span class="state-tag">Checking...</span>
              </Show>
            </div>
          </div>

          <div class="version-compare" aria-label="Firmware version comparison">
            <div class="ver-row">
              <span class="ver-label">Current</span>
              <span class="ver-colon">:</span>
              <span class="ver-seq">
                <span class={`ver-part ${deviceInfo() ? "" : "pending"}`} title="UI">
                  {deviceInfo() ? `${deviceInfo()!.versionUi}.` : "---"}
                </span>
                <span
                  class={`ver-part ${deviceInfo()?.versionDsp != null ? "" : "pending"}`}
                  title="DSP"
                >
                  {deviceInfo()?.versionDsp != null ? `${deviceInfo()!.versionDsp}.` : "---"}
                </span>
                <Show when={hasGps()}>
                  <span
                    class={`ver-part ${deviceInfo()?.versionGps != null ? "" : "pending"}`}
                    title="GPS"
                  >
                    {deviceInfo()?.versionGps != null ? `${deviceInfo()!.versionGps}.` : "---"}
                  </span>
                  <span
                    class={`ver-part ${deviceInfo()?.versionGpsDb != null ? "" : "pending"}`}
                    title="GPS DB"
                  >
                    {deviceInfo()?.versionGpsDb != null
                      ? `${formatSlashDate(deviceInfo()!.versionGpsDb)}.`
                      : "----/--/--"}
                  </span>
                </Show>
                <span
                  class={`ver-part ${deviceInfo()?.versionSound != null ? "" : "pending"}`}
                  title="Sound DB"
                >
                  {deviceInfo()?.versionSound != null
                    ? `${deviceInfo()!.versionSound}${hasBle() ? "." : ""}`
                    : "---"}
                </span>
                <Show when={hasBle()}>
                  <span
                    class={`ver-part ${deviceInfo()?.versionBle != null ? "" : "pending"}`}
                    title="BLE"
                  >
                    {formatNum(deviceInfo()?.versionBle ?? null)}
                  </span>
                </Show>
              </span>
            </div>

            <hr class="ver-divider" />

            <div class="ver-row">
              <span class="ver-label">Latest</span>
              <span class="ver-colon">:</span>
              <span class="ver-seq">
                <span
                  class={`ver-part ${
                    latestSummary().ui === null
                      ? "pending"
                      : deviceInfo() && latestSummary().ui! > deviceInfo()!.versionUi
                        ? "outdated"
                        : ""
                  }`}
                  title="UI"
                >
                  {latestSummary().ui !== null ? `${latestSummary().ui}.` : "---"}
                </span>
                <span
                  class={`ver-part ${
                    latestSummary().dsp === null
                      ? "pending"
                      : deviceInfo()?.versionDsp != null &&
                          latestSummary().dsp! > deviceInfo()!.versionDsp!
                        ? "outdated"
                        : ""
                  }`}
                  title="DSP"
                >
                  {latestSummary().dsp !== null ? `${latestSummary().dsp}.` : "---"}
                </span>
                <Show when={hasGps()}>
                  <span
                    class={`ver-part ${
                      latestSummary().gps === null
                        ? "pending"
                        : deviceInfo()?.versionGps != null &&
                            latestSummary().gps! > deviceInfo()!.versionGps!
                          ? "outdated"
                          : ""
                    }`}
                    title="GPS"
                  >
                    {latestSummary().gps !== null ? `${latestSummary().gps}.` : "---"}
                  </span>
                  <span
                    class={`ver-part ${
                      latestSummary().db === null
                        ? "pending"
                        : deviceInfo()?.versionGpsDb != null &&
                            latestSummary().db! > deviceInfo()!.versionGpsDb!
                          ? "outdated"
                          : ""
                    }`}
                    title="GPS DB"
                  >
                    {latestSummary().db !== null
                      ? `${formatSlashDate(latestSummary().db)}.`
                      : "----/--/--"}
                  </span>
                </Show>
                <span
                  class={`ver-part ${
                    latestSummary().sound === null
                      ? "pending"
                      : deviceInfo()?.versionSound != null &&
                          latestSummary().sound! > deviceInfo()!.versionSound!
                        ? "outdated"
                        : ""
                  }`}
                  title="Sound DB"
                >
                  {latestSummary().sound !== null
                    ? `${latestSummary().sound}${hasBle() ? "." : ""}`
                    : "---"}
                </span>
                <Show when={hasBle()}>
                  <span
                    class={`ver-part ${
                      latestSummary().ble === null
                        ? "pending"
                        : deviceInfo()?.versionBle != null &&
                            latestSummary().ble! > deviceInfo()!.versionBle!
                          ? "outdated"
                          : ""
                    }`}
                    title="BLE"
                  >
                    {formatNum(latestSummary().ble)}
                  </span>
                </Show>
              </span>
            </div>
          </div>

          <div class="status-line">
            <span>{statusMsg()}</span>
          </div>
        </div>
      </section>

      <Show when={errorMsg()}>
        <div class="error-banner" role="alert">
          {errorMsg()}
        </div>
      </Show>

      <nav class="nav-tabs" aria-label="Tool sections">
        <button
          class={`nav-tab ${mainTab() === "update" ? "active" : ""}`}
          onClick={() => setMainTab("update")}
        >
          Update
        </button>
        <button
          class={`nav-tab ${mainTab() === "settings" ? "active" : ""}`}
          onClick={() => setMainTab("settings")}
        >
          User Settings
        </button>
        <Show when={!deviceInfo() || deviceInfo()!.supportsWifi}>
          <button
            class={`nav-tab ${mainTab() === "wifi" ? "active" : ""}`}
            onClick={() => setMainTab("wifi")}
          >
            Wi-Fi
          </button>
        </Show>
        <button
          class={`nav-tab ${mainTab() === "log" ? "active" : ""}`}
          onClick={() => setMainTab("log")}
        >
          Log ({logs().length})
        </button>
      </nav>

      <Show when={mainTab() === "update"}>
        <section class="panel">
          <div class="toolbar">
            <div class="actions">
              <Show when={fwFileName()}>
                <span class="mono muted">{fwFileName()}</span>
              </Show>
              <Show when={!deviceInfo()?.fwSlug}>
                <select
                  value={fwSlug()}
                  disabled={busy()}
                  onChange={(e) => selectOfflineModel(e.currentTarget.value)}
                >
                  <For each={DOWNLOAD_SLUGS}>{(slug) => <option value={slug}>{slug}</option>}</For>
                </select>
                <button
                  disabled={busy() || checkingLatest()}
                  onClick={() =>
                    void runAction(`Fetching latest ${fwSlug()} release...`, async () => {
                      await fetchLatestForSlug(fwSlug());
                      setStatusMsg(`Loaded latest ${fwSlug()} firmware.`);
                    })
                  }
                >
                  Fetch Latest {fwSlug()} [uniden.info]
                </button>
              </Show>
            </div>
            <label
              class="file-btn"
              title="Open local .zip or .bin"
              aria-label="Open local .zip or .bin"
            >
              <input
                type="file"
                accept=".bin,.zip"
                hidden
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0];
                  if (f) {
                    void runAction(`Loading ${f.name}...`, async () => {
                      await loadFirmwareBytes(f.name, new Uint8Array(await f.arrayBuffer()));
                      setStatusMsg(`Loaded ${f.name}.`);
                    });
                  }
                  e.currentTarget.value = "";
                }}
              />
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M8 11V2.5M8 2.5L4.5 6M8 2.5L11.5 6M2.5 11.5V13.5H13.5V11.5"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="square"
                />
              </svg>
            </label>
          </div>

          <Show
            when={fwBlocks().length > 0}
            fallback={
              <div class="empty-hint">
                Connect your detector to auto-fetch the latest Uniden release, or open a local{" "}
                <code>.zip</code> / <code>.bin</code> file.
              </div>
            }
          >
            <div class="table-scroll">
              <table class="settings-grid fw-grid">
                <thead>
                  <tr>
                    <th>Flash</th>
                    <th>Component</th>
                    <th>Version / Date</th>
                    <th>Size</th>
                    <th>Offset</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={fwBlocks()}>
                    {(blk, idx) => (
                      <tr>
                        <td>
                          <input
                            type="checkbox"
                            checked={!!selectedBlocks()[idx()]}
                            onChange={(e) =>
                              setSelectedBlocks((prev) => ({
                                ...prev,
                                [idx()]: e.currentTarget.checked,
                              }))
                            }
                          />
                        </td>
                        <td class="setting-name">{blk.label}</td>
                        <td class="mono">
                          {blk.version > 10000 ? formatSlashDate(blk.version) : String(blk.version)}
                        </td>
                        <td class="mono">{blk.length.toLocaleString()} B</td>
                        <td class="mono">0x{blk.offset.toString(16)}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>

            <Show when={flashProgress()}>
              {(p) => (
                <div>
                  <div class="progress-wrap">
                    <div class="progress-fill" style={{ width: `${p().percent}%` }} />
                  </div>
                  <div class="progress-text">
                    {p().stage}: block {p().currentBlock} / {p().totalBlocks} ({p().percent}%)
                  </div>
                </div>
              )}
            </Show>

            <div class="actions">
              <button
                class="primary"
                disabled={busy() || !connectedLabel()}
                onClick={() => void flashSelectedFirmware()}
              >
                Start Update
              </button>
            </div>
          </Show>
        </section>
      </Show>

      <Show when={mainTab() === "settings" && settingsUnsupported()}>
        <section class="panel">
          <p>{settingsUnsupported()}</p>
        </section>
      </Show>

      <Show when={mainTab() === "settings" && !settingsUnsupported()}>
        <section class="panel settings-panel">
          <div class="toolbar">
            <div class="actions">
              <Show when={!deviceInfo()}>
                <select
                  value={schemaName()}
                  disabled={busy()}
                  onChange={(e) => switchOfflineSchema(e.currentTarget.value)}
                >
                  <For each={SCHEMAS}>
                    {(item) => (
                      <option value={item.name}>
                        {item.name} ({item.nvLen}B)
                      </option>
                    )}
                  </For>
                </select>
              </Show>
              <button
                disabled={busy() || !connectedLabel()}
                onClick={() => void loadSettingsFromDetector()}
              >
                Load from {heroModelName()}
              </button>
              <button
                class="primary"
                disabled={busy() || !connectedLabel()}
                onClick={() => void saveSettingsToDetector()}
              >
                Write to {heroModelName()}
                <Show when={modifiedCount() > 0}> ({modifiedCount()})</Show>
              </button>
            </div>
            <div class="actions">
              <label class="file-btn">
                <input
                  type="file"
                  accept=".bin"
                  hidden
                  onChange={(e) => {
                    const f = e.currentTarget.files?.[0];
                    if (f) void importSettingsBin(f);
                    e.currentTarget.value = "";
                  }}
                />
                Import
              </label>
              <button disabled={busy()} onClick={exportSettingsBin}>
                Export
              </button>
            </div>
          </div>

          <Show when={availablePresets().length > 0 || hasTimezoneMenu()}>
            <div class="toolbar">
              <div class="actions">
                <Show when={availablePresets().length > 0}>
                  <span class="mono muted">Preset</span>
                  <select
                    value={selectedPresetId()}
                    disabled={busy()}
                    onChange={(e) => {
                      const id = e.currentTarget.value;
                      if (id === "") {
                        const dev = deviceSettingsValues();
                        if (dev) {
                          setSettingsValues(dev.slice());
                          setSelectedPresetId("");
                          setStatusMsg(`Reverted settings to ${heroModelName()}.`);
                        }
                        return;
                      }
                      const found = availablePresets().find((p) => p.id === id);
                      if (found) {
                        setSelectedPresetId(id);
                        handleApplyPreset(found);
                      }
                    }}
                  >
                    <Show when={deviceSettingsValues()}>
                      <option value="">On {heroModelName()}</option>
                    </Show>
                    <Show when={selectedPresetId() === "custom"}>
                      <option value="custom">Custom</option>
                    </Show>
                    <For each={availablePresets()}>
                      {(preset) => <option value={preset.id}>{preset.label}</option>}
                    </For>
                  </select>
                  <a
                    class="link-btn icon-btn"
                    href="https://github.com/u-k-g/ukg/blob/master/apps/uniden-r/PRESETS.md"
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Preset notes on GitHub"
                    aria-label="Preset notes on GitHub"
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.35" />
                      <path
                        d="M8 7.2v3.6"
                        stroke="currentColor"
                        stroke-width="1.4"
                        stroke-linecap="round"
                      />
                      <circle cx="8" cy="4.9" r="0.85" fill="currentColor" />
                    </svg>
                  </a>
                </Show>
              </div>
              <Show when={hasTimezoneMenu()}>
                <label class="tz-toggle">
                  <input
                    type="checkbox"
                    checked={autoTimezone()}
                    onChange={(e) => toggleAutoTimezone(e.currentTarget.checked)}
                  />
                  <span>Auto Timezone</span>
                  <span class="mono muted">({browserTz.label})</span>
                </label>
              </Show>
            </div>
          </Show>

          <div class="sub-tabs-bar">
            <div class="sub-tabs">
              <Show when={!searchQuery().trim()}>
                <For
                  each={TABS.filter((tab) => activeSchema().settings.some((m) => m.tab === tab.id))}
                >
                  {(tab) => {
                    const tabDiffs = () => modifiedCountForTab(tab.id);
                    return (
                      <button
                        class={`sub-tab ${settingsTab() === tab.id ? "active" : ""}`}
                        onClick={() => setSettingsTab(tab.id)}
                      >
                        {tab.label}
                        <Show when={tabDiffs() > 0}>
                          <span class="tab-diff-count"> ({tabDiffs()})</span>
                        </Show>
                      </button>
                    );
                  }}
                </For>
              </Show>
            </div>
            <input
              type="search"
              placeholder="Search..."
              value={searchQuery()}
              onInput={(e) => setSearchQuery(e.currentTarget.value)}
            />
          </div>

          <table class="settings-grid">
            <thead>
              <tr>
                <th>Setting</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              <For each={visibleMenus()}>
                {({ setting: menu, index }) => {
                  const opts = () => getActiveOptions(activeSchema(), menu, settingsValues());
                  const curVal = () => settingsValues()[index] ?? 0;
                  const modified = () => isSettingModified(index);
                  const deviceValLabel = () => {
                    const dev = deviceSettingsValues();
                    if (!dev) return "";
                    return formatSettingLabel(activeSchema(), menu, dev, dev[index] ?? 0);
                  };
                  return (
                    <tr class={modified() ? "setting-modified" : ""}>
                      <td>
                        <div class="setting-name">{menu.name}</div>
                        <Show when={menu.description}>
                          <div class="setting-desc">{menu.description}</div>
                        </Show>
                      </td>
                      <td class="setting-ctrl">
                        <div class="setting-ctrl-inner">
                          <select
                            value={String(curVal())}
                            onChange={(e) => updateSetting(index, Number(e.currentTarget.value))}
                          >
                            <For each={opts().values}>
                              {(val, idx) => (
                                <option value={String(val)}>
                                  {opts().labels[idx()] ?? String(val)}
                                </option>
                              )}
                            </For>
                          </select>
                          <Show when={modified()}>
                            <button
                              type="button"
                              class="revert-btn"
                              title={`Revert to ${heroModelName()}: ${deviceValLabel()}`}
                              aria-label={`Revert ${menu.name} to ${heroModelName()} value (${deviceValLabel()})`}
                              onClick={() => revertSetting(index)}
                            >
                              <svg
                                width="13"
                                height="13"
                                viewBox="0 0 16 16"
                                fill="none"
                                aria-hidden="true"
                              >
                                <path
                                  d="M6 3.5L2.5 7L6 10.5M3 7H10C12.2 7 13.5 8.3 13.5 10.25C13.5 12.2 12.2 13.5 10 13.5H7.5"
                                  stroke="currentColor"
                                  stroke-width="1.5"
                                  stroke-linecap="square"
                                />
                              </svg>
                            </button>
                          </Show>
                        </div>
                      </td>
                    </tr>
                  );
                }}
              </For>
            </tbody>
          </table>
        </section>
      </Show>

      <Show when={mainTab() === "wifi"}>
        <section class="panel">
          <div class="muted">
            Wi-Fi credentials use the <code>LEG</code> / <code>LES</code> protocol (R4w / R8w).
          </div>
          <div class="wifi-form">
            <div class="actions">
              <button disabled={busy() || !connectedLabel()} onClick={() => void readWifi()}>
                Read Wi-Fi Status
              </button>
            </div>
            <Show when={wifiCurrent()}>
              <div class="mono">Device reported: {wifiCurrent()}</div>
            </Show>
            <div class="field">
              <label for="wifi-ssid">SSID</label>
              <input
                id="wifi-ssid"
                type="text"
                value={wifiSsid()}
                onInput={(e) => setWifiSsid(e.currentTarget.value)}
                placeholder="Network name"
              />
            </div>
            <div class="field">
              <label for="wifi-pass">Password</label>
              <input
                id="wifi-pass"
                type={showPass() ? "text" : "password"}
                value={wifiPass()}
                onInput={(e) => setWifiPass(e.currentTarget.value)}
                placeholder="Wi-Fi password"
              />
            </div>
            <div class="actions">
              <button onClick={() => setShowPass((v) => !v)}>
                {showPass() ? "Hide" : "Show"} Password
              </button>
              <button
                class="primary"
                disabled={busy() || !connectedLabel() || !wifiSsid()}
                onClick={() => void saveWifi()}
              >
                Save Wi-Fi to {heroModelName()}
              </button>
            </div>
          </div>
        </section>
      </Show>

      <Show when={mainTab() === "log"}>
        <section class="panel">
          <div class="toolbar">
            <span class="mono muted">Session log</span>
            <button onClick={() => setLogs([])}>Clear</button>
          </div>
          <pre class="log-box">{logs().join("\n") || "(empty)"}</pre>
        </section>
      </Show>
    </div>
  );
}
