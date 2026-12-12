import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { type DeviceInfo, type FlashProgress, UnidenProtocol } from "./protocol";
import {
  type CompactSchema,
  createDefaultValues,
  decodeNvToSettings,
  encodeSettingsToNv,
  getActiveOptions,
  getDescription,
  getSchemaByName,
  listAllSchemas,
  MENU_TABS,
  selectSchemaForDevice,
} from "./settings-codec";
import {
  hasWebSerial,
  hasWebUsb,
  requestWebSerialTransport,
  requestWebUsbTransport,
  type SerialTransport,
} from "./transport";
import { buildUsetFile, type FirmwareBlock, parseFirmwareBin, parseUsetFile, wasm } from "./wasm";
import { extractBinFromZip } from "./zip";

type MainTab = "settings" | "firmware" | "wifi" | "log";

const DOWNLOAD_SLUGS = ["R8w", "R8", "R4W", "R4", "R7", "R3", "R1"] as const;

function formatVer(v: number | null): string {
  if (v === null) return "-";
  return (v / 100).toFixed(2);
}

function formatDate(d: number | null): string {
  if (d === null) return "-";
  const s = String(d);
  if (s.length === 8) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return s;
}

export function App() {
  const allSchemas = listAllSchemas();

  const [mainTab, setMainTab] = createSignal<MainTab>("settings");
  const [busy, setBusy] = createSignal(false);
  const [statusMsg, setStatusMsg] = createSignal(
    "Disconnected. Connect via WebUSB (no driver) or edit .bin files offline.",
  );
  const [errorMsg, setErrorMsg] = createSignal<string | null>(null);
  const [logs, setLogs] = createSignal<string[]>([]);

  let transport: SerialTransport | null = null;
  let proto: UnidenProtocol | null = null;

  const [connectedLabel, setConnectedLabel] = createSignal<string | null>(null);
  const [deviceInfo, setDeviceInfo] = createSignal<DeviceInfo | null>(null);

  // Settings state
  const [schemaName, setSchemaName] = createSignal<string>("R8_v144");
  const activeSchema = createMemo<CompactSchema>(
    () => getSchemaByName(schemaName()) ?? allSchemas[0].schema,
  );
  const [settingsValues, setSettingsValues] = createSignal<number[]>(
    createDefaultValues(activeSchema()),
  );
  const [origNvBytes, setOrigNvBytes] = createSignal<Uint8Array | undefined>(undefined);
  const [settingsTab, setSettingsTab] = createSignal<number>(0);
  const [searchQuery, setSearchQuery] = createSignal<string>("");

  // Firmware state
  const [fwSlug, setFwSlug] = createSignal<string>("R8");
  const [fwFileName, setFwFileName] = createSignal<string | null>(null);
  const [fwBinBytes, setFwBinBytes] = createSignal<Uint8Array | null>(null);
  const [fwBlocks, setFwBlocks] = createSignal<FirmwareBlock[]>([]);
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
    setStatusMsg("Disconnected.");
    log("Disconnected.");
  };

  onCleanup(() => {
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
        log(`Selected ${t.label}, starting handshake...`);
        await p.enterDownloadMode(4000);
        log("Handshake complete. Reading detector versions...");
        const info = await p.readDeviceInfo();

        transport = t;
        proto = p;
        setConnectedLabel(t.label);
        setDeviceInfo(info);
        if (
          info.fwSlug &&
          DOWNLOAD_SLUGS.includes(info.fwSlug as (typeof DOWNLOAD_SLUGS)[number])
        ) {
          setFwSlug(info.fwSlug);
        }

        const matched = selectSchemaForDevice(info.modelId, info.versionUi);
        if (matched) {
          setSchemaName(matched.name);
          setSettingsValues(createDefaultValues(matched.schema));
          log(
            `Matched schema ${matched.name} (${matched.schema.menus.length} menus, ${matched.schema.nvLen} NV bytes).`,
          );
        }

        // Auto-read settings from detector
        try {
          const nv = await p.readUserSettings();
          setOrigNvBytes(nv);
          const sc = activeSchema();
          setSettingsValues(decodeNvToSettings(sc, nv));
          log(`Read ${nv.length} bytes of user settings from detector.`);
        } catch (err) {
          log(
            `Could not auto-read user settings: ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        setStatusMsg(`Connected to ${info.modelName} (UI v${formatVer(info.versionUi)}).`);
      },
    );
  };

  const switchOfflineSchema = (name: string) => {
    setSchemaName(name);
    const sc = getSchemaByName(name);
    if (sc) {
      setOrigNvBytes(undefined);
      setSettingsValues(createDefaultValues(sc));
      log(`Switched active schema to ${name} (${sc.nvLen} NV bytes).`);
    }
  };

  const updateSetting = (menuIdx: number, newVal: number) => {
    const sc = activeSchema();
    const menu = sc.menus[menuIdx];
    setSettingsValues((prev) => {
      const next = prev.slice();
      const oldVal = next[menuIdx];
      next[menuIdx] = newVal;

      // Convert speed settings automatically when Unit (mph <-> km/h) changes
      if (menu && menu.n === "Unit" && oldVal !== newVal) {
        const toMetric = newVal === 1;
        for (const m of sc.menus) {
          if (m.a === 1) {
            const cur = next[m.i];
            const converted = toMetric ? wasm.mph_to_kmph(cur) : wasm.kmph_to_mph(cur);
            const opts = getActiveOptions(sc, m, next);
            if (opts.values.includes(converted)) {
              next[m.i] = converted;
            } else if (opts.values.length > 0) {
              // Snap to closest valid option
              let best = opts.values[0];
              for (const v of opts.values) {
                if (Math.abs(v - converted) < Math.abs(best - converted)) best = v;
              }
              next[m.i] = best;
            }
          }
        }
      }
      return next;
    });
  };

  const loadSettingsFromDetector = async () => {
    if (!proto) return;
    await runAction("Reading user settings from detector...", async () => {
      const nv = await proto!.readUserSettings();
      setOrigNvBytes(nv);
      setSettingsValues(decodeNvToSettings(activeSchema(), nv));
      setStatusMsg(`Loaded ${nv.length} NV bytes from detector.`);
      log(`Loaded ${nv.length} NV bytes from detector.`);
    });
  };

  const saveSettingsToDetector = async () => {
    if (!proto) return;
    await runAction("Writing user settings to detector...", async () => {
      const nv = encodeSettingsToNv(activeSchema(), settingsValues(), origNvBytes());
      await proto!.writeUserSettings(nv);
      setOrigNvBytes(nv);
      setStatusMsg(`Saved ${nv.length} NV bytes to detector.`);
      log(`Wrote ${nv.length} NV bytes to detector.`);
    });
  };

  const importSettingsBin = async (file: File) => {
    await runAction(`Importing ${file.name}...`, async () => {
      const raw = new Uint8Array(await file.arrayBuffer());
      const parsed = parseUsetFile(raw);
      const matched = selectSchemaForDevice(parsed.modelId, parsed.versionUi);
      if (matched) {
        setSchemaName(matched.name);
      }
      const sc = activeSchema();
      const padded = new Uint8Array(sc.nvLen);
      padded.fill(0xff);
      padded.set(parsed.nvData.subarray(0, Math.min(parsed.nvData.length, sc.nvLen)));
      setOrigNvBytes(padded);
      setSettingsValues(decodeNvToSettings(sc, padded));
      setStatusMsg(
        `Imported ${file.name} (model 0x${parsed.modelId.toString(16)}, UI v${formatVer(parsed.versionUi)}).`,
      );
      log(`Imported ${file.name}: ${parsed.nvData.length} NV bytes.`);
    });
  };

  const exportSettingsBin = () => {
    const sc = activeSchema();
    const nv = encodeSettingsToNv(sc, settingsValues(), origNvBytes());
    const info = deviceInfo();
    const modelId = info?.modelId ?? 0x12;
    const versionUi = info?.versionUi ?? sc.ver;
    const bin = buildUsetFile(modelId, versionUi, nv);
    const blob = new Blob([bin.buffer as ArrayBuffer], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${schemaName()}_settings.bin`;
    a.click();
    URL.revokeObjectURL(url);
    log(`Exported ${a.download} (${bin.length} bytes).`);
  };

  const loadFirmwareBytes = async (name: string, bytes: Uint8Array) => {
    let binBytes = bytes;
    let binName = name;
    if (name.toLowerCase().endsWith(".zip")) {
      const extracted = await extractBinFromZip(bytes);
      binBytes = extracted.data;
      binName = `${name} -> ${extracted.name}`;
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
    setStatusMsg(`Parsed ${blocks.length} firmware block(s) from ${binName}.`);
    log(
      `Parsed ${blocks.length} block(s) from ${binName} (${binBytes.length.toLocaleString()} bytes).`,
    );
  };

  const downloadLatestFromUniden = async () => {
    const slug = fwSlug();
    await runAction(`Checking Uniden for latest ${slug} firmware...`, async () => {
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
      log(`Found ${meta.filename} (${meta.date}). Downloading...`);
      setStatusMsg(`Downloading ${meta.filename}...`);
      const zipRes = await fetch(meta.downloadUrl);
      if (!zipRes.ok) {
        throw new Error(`Download failed (HTTP ${zipRes.status})`);
      }
      const zipBytes = new Uint8Array(await zipRes.arrayBuffer());
      await loadFirmwareBytes(meta.filename, zipBytes);
    });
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
        setStatusMsg("Firmware update complete. Re-reading versions...");
        const refreshed = await proto!.readDeviceInfo();
        setDeviceInfo(refreshed);
        setStatusMsg(
          `Update complete. ${refreshed.modelName} UI v${formatVer(refreshed.versionUi)}.`,
        );
      },
    );
  };

  const readWifi = async () => {
    if (!proto) return;
    await runAction("Reading Wi-Fi info from detector...", async () => {
      const info = await proto!.readWifiInfo();
      setWifiCurrent(info);
      setStatusMsg("Read Wi-Fi info from detector.");
      log(`Wi-Fi info: ${info}`);
    });
  };

  const saveWifi = async () => {
    if (!proto) return;
    await runAction("Writing Wi-Fi credentials to detector...", async () => {
      await proto!.writeWifiInfo(wifiSsid(), wifiPass());
      setStatusMsg("Saved Wi-Fi credentials to detector.");
      log(`Wrote Wi-Fi SSID "${wifiSsid()}".`);
    });
  };

  const visibleMenus = createMemo(() => {
    const sc = activeSchema();
    const tab = settingsTab();
    const q = searchQuery().trim().toLowerCase();
    return sc.menus.filter((m) => {
      if (m.a === 5 || !m.n) return false;
      if (q) {
        return m.n.toLowerCase().includes(q) || getDescription(m).toLowerCase().includes(q);
      }
      return m.t === tab;
    });
  });

  return (
    <div class="shell">
      <header class="topbar">
        <div class="brand">
          <h1>Uniden R Series Tool</h1>
          <span>r.ukg.one</span>
        </div>
        <div class="actions">
          <button
            class="primary"
            disabled={busy() || !hasWebUsb()}
            onClick={() => void connectWith("webusb")}
            title="Direct driverless USB connection for CP210x and Attowave devices"
          >
            Connect (WebUSB)
          </button>
          <button
            disabled={busy() || !hasWebSerial()}
            onClick={() => void connectWith("webserial")}
            title="Fallback when the OS serial driver already claimed the port"
          >
            Connect (Web Serial)
          </button>
          <Show when={connectedLabel()}>
            <button disabled={busy()} onClick={() => void disconnect()}>
              Disconnect
            </button>
          </Show>
        </div>
      </header>

      <section class="status-bar" aria-label="Detector status">
        <div class="stat">
          <div class="stat-label">Connection</div>
          <div class="stat-val">{connectedLabel() ?? "Offline"}</div>
        </div>
        <div class="stat">
          <div class="stat-label">Model</div>
          <div class="stat-val">{deviceInfo()?.modelName ?? "-"}</div>
        </div>
        <div class="stat">
          <div class="stat-label">UI / DSP / GPS</div>
          <div class="stat-val">
            {deviceInfo()
              ? `${formatVer(deviceInfo()!.versionUi)} / ${formatVer(deviceInfo()!.versionDsp)} / ${formatVer(deviceInfo()!.versionGps)}`
              : "-"}
          </div>
        </div>
        <div class="stat">
          <div class="stat-label">Sound DB</div>
          <div class="stat-val">
            {deviceInfo()?.versionSound !== null && deviceInfo()
              ? `v${formatVer(deviceInfo()!.versionSound)} (${deviceInfo()!.voiceIc ?? "?"})`
              : "-"}
          </div>
        </div>
        <div class="stat">
          <div class="stat-label">GPS DB</div>
          <div class="stat-val">{formatDate(deviceInfo()?.versionGpsDb ?? null)}</div>
        </div>
        <div class="stat">
          <div class="stat-label">BLE</div>
          <div class="stat-val">{formatVer(deviceInfo()?.versionBle ?? null)}</div>
        </div>
      </section>

      <Show when={errorMsg()}>
        <div class="error" role="alert">
          {errorMsg()}
        </div>
      </Show>
      <div class="notice">{statusMsg()}</div>

      <nav class="nav-tabs" aria-label="Tool sections">
        <button
          class={`nav-tab ${mainTab() === "settings" ? "active" : ""}`}
          onClick={() => setMainTab("settings")}
        >
          Settings
        </button>
        <button
          class={`nav-tab ${mainTab() === "firmware" ? "active" : ""}`}
          onClick={() => setMainTab("firmware")}
        >
          Firmware &amp; DB
        </button>
        <button
          class={`nav-tab ${mainTab() === "wifi" ? "active" : ""}`}
          onClick={() => setMainTab("wifi")}
        >
          Wi-Fi
        </button>
        <button
          class={`nav-tab ${mainTab() === "log" ? "active" : ""}`}
          onClick={() => setMainTab("log")}
        >
          Log ({logs().length})
        </button>
      </nav>

      <Show when={mainTab() === "settings"}>
        <section class="panel">
          <div class="toolbar">
            <div class="actions">
              <label class="mono">
                Schema{" "}
                <select
                  value={schemaName()}
                  disabled={busy()}
                  onChange={(e) => switchOfflineSchema(e.currentTarget.value)}
                >
                  <For each={allSchemas}>
                    {(item) => (
                      <option value={item.name}>
                        {item.name} ({item.schema.nvLen}B)
                      </option>
                    )}
                  </For>
                </select>
              </label>
              <button
                disabled={busy() || !connectedLabel()}
                onClick={() => void loadSettingsFromDetector()}
              >
                Load from Detector
              </button>
              <button
                class="primary"
                disabled={busy() || !connectedLabel()}
                onClick={() => void saveSettingsToDetector()}
              >
                Save to Detector
              </button>
              <label>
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
                <span
                  style={{
                    display: "inline-block",
                    border: "1px solid var(--border)",
                    padding: "5px 10px",
                    cursor: "pointer",
                  }}
                >
                  Import .bin
                </span>
              </label>
              <button disabled={busy()} onClick={exportSettingsBin}>
                Export .bin
              </button>
            </div>
            <input
              type="search"
              placeholder="Filter settings..."
              value={searchQuery()}
              onInput={(e) => setSearchQuery(e.currentTarget.value)}
            />
          </div>

          <Show when={!searchQuery().trim()}>
            <div class="sub-tabs">
              <For each={MENU_TABS}>
                {(tab) => (
                  <button
                    class={`sub-tab ${settingsTab() === tab.id ? "active" : ""}`}
                    onClick={() => setSettingsTab(tab.id)}
                  >
                    {tab.label}
                  </button>
                )}
              </For>
            </div>
          </Show>

          <table class="settings-grid">
            <thead>
              <tr>
                <th>Setting</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>
              <For each={visibleMenus()}>
                {(menu) => {
                  const opts = () => getActiveOptions(activeSchema(), menu, settingsValues());
                  const curVal = () => settingsValues()[menu.i] ?? 0;
                  return (
                    <tr>
                      <td>
                        <div class="setting-name">{menu.n}</div>
                        <Show when={getDescription(menu)}>
                          <div class="setting-desc">{getDescription(menu)}</div>
                        </Show>
                      </td>
                      <td class="setting-ctrl">
                        <select
                          value={String(curVal())}
                          onChange={(e) => updateSetting(menu.i, Number(e.currentTarget.value))}
                        >
                          <For each={opts().values}>
                            {(val, idx) => (
                              <option value={String(val)}>
                                {opts().labels[idx()] ?? String(val)}
                              </option>
                            )}
                          </For>
                        </select>
                      </td>
                    </tr>
                  );
                }}
              </For>
            </tbody>
          </table>
        </section>
      </Show>

      <Show when={mainTab() === "firmware"}>
        <section class="panel">
          <div class="toolbar">
            <div class="actions">
              <label class="mono">
                Uniden Release{" "}
                <select
                  value={fwSlug()}
                  disabled={busy()}
                  onChange={(e) => setFwSlug(e.currentTarget.value)}
                >
                  <For each={DOWNLOAD_SLUGS}>{(slug) => <option value={slug}>{slug}</option>}</For>
                </select>
              </label>
              <button
                class="primary"
                disabled={busy()}
                onClick={() => void downloadLatestFromUniden()}
              >
                Fetch Latest from Uniden
              </button>
            </div>
            <label>
              <input
                type="file"
                accept=".bin,.zip"
                hidden
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0];
                  if (f) {
                    void runAction(`Loading ${f.name}...`, async () => {
                      await loadFirmwareBytes(f.name, new Uint8Array(await f.arrayBuffer()));
                    });
                  }
                  e.currentTarget.value = "";
                }}
              />
              <span
                style={{
                  display: "inline-block",
                  border: "1px solid var(--border)",
                  padding: "5px 10px",
                  cursor: "pointer",
                }}
              >
                Open Local .zip / .bin
              </span>
            </label>
          </div>

          <Show
            when={fwBlocks().length > 0}
            fallback={
              <div class="dropzone">
                Fetch the latest Uniden release above or open a local <code>.zip</code> /{" "}
                <code>.bin</code> file to inspect and flash.
              </div>
            }
          >
            <div class="mono">Loaded: {fwFileName()}</div>
            <table class="settings-grid">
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
                        {blk.version > 10000
                          ? formatDate(blk.version)
                          : `v${formatVer(blk.version)}`}
                      </td>
                      <td class="mono">{blk.length.toLocaleString()} B</td>
                      <td class="mono">0x{blk.offset.toString(16)}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>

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
                Flash Selected Blocks
              </button>
            </div>
          </Show>
        </section>
      </Show>

      <Show when={mainTab() === "wifi"}>
        <section class="panel">
          <div class="notice">
            Wi-Fi configuration uses the <code>LEG</code> and <code>LES</code> commands supported on
            R4w and R8w.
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
                Save Wi-Fi to Detector
              </button>
            </div>
          </div>
        </section>
      </Show>

      <Show when={mainTab() === "log"}>
        <section class="panel">
          <div class="toolbar">
            <span class="mono">Session log</span>
            <button onClick={() => setLogs([])}>Clear</button>
          </div>
          <pre class="log-box">{logs().join("\n") || "(empty)"}</pre>
        </section>
      </Show>
    </div>
  );
}
