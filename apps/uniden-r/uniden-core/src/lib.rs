use std::slice;

// Firmware block kind IDs returned by parse_firmware_bin
pub const KIND_UI_LEGACY: u32 = 1; // DRSWMAI
pub const KIND_DSP_LEGACY: u32 = 2; // DRSWDSP
pub const KIND_GPS_LEGACY: u32 = 3; // DRSWSUB
pub const KIND_SOUND_LEGACY: u32 = 4; // DRSWSDB
pub const KIND_GPSDB_LEGACY: u32 = 5; // GPSD / DRSWGDB or standalone LRDB/DFDB/IRDB
pub const KIND_GPSDB_AES: u32 = 6; // GASD / DRSWGAE or standalone AEUS/AENZ/AEIL/AEEU
pub const KIND_BLE: u32 = 7; // BLES / DRSWBLE
pub const KIND_ST_UI: u32 = 8; // STUI / DRSWSTU
pub const KIND_ST_DSP: u32 = 9; // STDS / DRSWSTD
pub const KIND_ST_GPS: u32 = 10; // STGP / DRSWSTG
pub const KIND_ST_SOUND: u32 = 11; // STSD / DRSWSTS
pub const KIND_SU_SOUND: u32 = 12; // SUSD / DRSWSUS
pub const KIND_N2_UI: u32 = 13; // N2UI / DRSWN2U
pub const KIND_N2_DSP: u32 = 14; // N2DS / DRSWN2D
pub const KIND_N2_GPS: u32 = 15; // N2GP / DRSWN2G
pub const KIND_N3_DSP: u32 = 16; // N3DS / DRSWN3D
pub const KIND_N3_GPS: u32 = 17; // N3GP / DRSWN3G
pub const KIND_NMGF: u32 = 18; // NMGF

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        drop(Vec::from_raw_parts(ptr, 0, len));
    }
}

pub fn checksum_bytes(data: &[u8]) -> u8 {
    data.iter().fold(0u8, |acc, &b| acc ^ b)
}

#[no_mangle]
pub unsafe extern "C" fn xor_checksum(ptr: *const u8, len: usize) -> u8 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    checksum_bytes(slice::from_raw_parts(ptr, len))
}

/// Exact inverse of Uniden's legacy 4-byte 2-bit-dibit transpose + key obfuscation.
/// Reads `buf[offset..offset + len]` and writes decoded bytes into `buf[0..len]`.
pub fn old_model_decode_slice(key: u8, buf: &mut [u8], offset: usize, len: usize) {
    if len < 4 || offset + len > buf.len() {
        return;
    }
    let mut i = 0;
    while i + 4 <= len {
        let b0 = buf[offset + i];
        let b1 = buf[offset + i + 1];
        let b2 = buf[offset + i + 2];
        let b3 = buf[offset + i + 3];
        for k in 0..4 {
            let s = k * 2;
            let t = ((b0 >> s) & 0x03)
                | (((b1 >> s) & 0x03) << 2)
                | (((b2 >> s) & 0x03) << 4)
                | (((b3 >> s) & 0x03) << 6);
            buf[i + k] = t.wrapping_sub(key);
        }
        i += 4;
    }
}

#[no_mangle]
pub unsafe extern "C" fn old_model_decode(key: u8, ptr: *mut u8, offset: usize, len: usize) {
    if ptr.is_null() || len < 4 {
        return;
    }
    let total = offset + len;
    let buf = slice::from_raw_parts_mut(ptr, total);
    old_model_decode_slice(key, buf, offset, len);
}

#[no_mangle]
pub extern "C" fn mph_to_kmph(mph: i32) -> i32 {
    if mph == 0 {
        return 0;
    }
    let scaled = ((mph as f32) * 1.609_344_f32) as i32;
    ((scaled + 5) / 10) * 10
}

#[no_mangle]
pub extern "C" fn kmph_to_mph(kmph: i32) -> i32 {
    if kmph == 0 {
        return 0;
    }
    let scaled = ((kmph as f32) * 0.621_371_f32) as i32;
    ((scaled + 2) / 5) * 5
}

// K-block 32-bit LE word packing (R4/R4w/R7/R8/R8w)
#[no_mangle]
pub extern "C" fn pack_k_block(
    mode: u32,
    raw_strength: u32,
    direction: u32,
    min_freq: u32,
    max_freq: u32,
) -> u32 {
    let mode_bits = if mode > 7 { 0 } else { (mode & 0x7) << 28 };
    let dir_bits = if direction == 3 {
        2 << 26
    } else {
        (direction & 0x3) << 26
    };
    let str_bits = (raw_strength & 0xFF) << 18;
    let min_off = if min_freq == 0x1FF {
        0x1FF
    } else {
        min_freq.wrapping_sub(23900) & 0x1FF
    };
    let max_off = if max_freq == 0x1FF {
        0x1FF
    } else {
        max_freq.wrapping_sub(23900) & 0x1FF
    };
    mode_bits | dir_bits | str_bits | (min_off << 9) | max_off
}

#[no_mangle]
pub extern "C" fn unpack_k_block_mode(word: u32) -> u32 {
    (word >> 28) & 0x7
}

#[no_mangle]
pub extern "C" fn unpack_k_block_strength(word: u32) -> u32 {
    (word >> 18) & 0xFF
}

#[no_mangle]
pub extern "C" fn unpack_k_block_dir(word: u32) -> u32 {
    let d = (word >> 26) & 0x3;
    if d == 3 {
        2
    } else {
        d
    }
}

#[no_mangle]
pub extern "C" fn unpack_k_block_min_freq(word: u32) -> u32 {
    let raw = (word >> 9) & 0x1FF;
    if raw == 0x1FF {
        23900
    } else {
        23900 + raw
    }
}

#[no_mangle]
pub extern "C" fn unpack_k_block_max_freq(word: u32) -> u32 {
    let raw = word & 0x1FF;
    if raw == 0x1FF {
        23900
    } else {
        23900 + raw
    }
}

// Ka-block 32-bit LE word packing (R4 v142 / R4w v127 / R8 v144 / R8w v142)
#[no_mangle]
pub extern "C" fn pack_ka_block(raw_strength: u32, min_freq: u32, max_freq: u32) -> u32 {
    let min_off = if min_freq < 33399 {
        0
    } else if min_freq > 35701 {
        35701 - 33399
    } else {
        min_freq - 33399
    };
    let max_off = if max_freq < 33399 {
        0
    } else if max_freq > 35701 {
        35701 - 33399
    } else {
        max_freq - 33399
    };
    ((raw_strength & 0xFF) << 24) | ((min_off & 0xFFF) << 12) | (max_off & 0xFFF)
}

#[no_mangle]
pub extern "C" fn unpack_ka_block_strength(word: u32) -> u32 {
    (word >> 24) & 0xFF
}

#[no_mangle]
pub extern "C" fn unpack_ka_block_min_freq(word: u32, is_block2: u32) -> u32 {
    let raw = (word >> 12) & 0xFFF;
    if raw == 0xFFF {
        if is_block2 != 0 {
            34999
        } else {
            33749
        }
    } else {
        33399 + raw
    }
}

#[no_mangle]
pub extern "C" fn unpack_ka_block_max_freq(word: u32, is_block2: u32) -> u32 {
    let raw = word & 0xFFF;
    if raw == 0xFFF {
        if is_block2 != 0 {
            35001
        } else {
            33751
        }
    } else {
        33399 + raw
    }
}

fn read_u16_le(data: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([data[off], data[off + 1]])
}

fn read_u24_le(data: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([data[off], data[off + 1], data[off + 2], 0])
}

fn read_u32_le(data: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]])
}

/// Parses a Uniden saved user settings `.bin` file (`USET` ... `USERSET`).
/// Writes `[model_id, version_ui, nv_offset, nv_len]` to `out_meta` (4 u32s).
/// Returns 0 on success, negative on error.
#[no_mangle]
pub unsafe extern "C" fn parse_uset(ptr: *const u8, len: usize, out_meta: *mut u32) -> i32 {
    if ptr.is_null() || out_meta.is_null() || len < 21 {
        return -1;
    }
    let data = slice::from_raw_parts(ptr, len);
    if &data[0..4] != b"USET" {
        return -2;
    }
    let hdr_len = read_u32_le(data, 4) as usize;
    let nv_len = read_u32_le(data, 8) as usize;
    if hdr_len != 12 || hdr_len + nv_len + 9 != len {
        return -3;
    }
    let trailer = hdr_len + nv_len;
    if &data[trailer + 2..trailer + 9] != b"USERSET" {
        return -4;
    }
    let packed = read_u16_le(data, trailer) as u32;
    let model_id = (packed >> 10) & 0x3F;
    let version_ui = packed & 0x3FF;
    let meta = slice::from_raw_parts_mut(out_meta, 4);
    meta[0] = model_id;
    meta[1] = version_ui;
    meta[2] = hdr_len as u32;
    meta[3] = nv_len as u32;
    0
}

/// Builds a Uniden saved user settings `.bin` file into `out_ptr` (caller allocates `nv_len + 21`).
#[no_mangle]
pub unsafe extern "C" fn build_uset(
    model_id: u32,
    version_ui: u32,
    nv_ptr: *const u8,
    nv_len: usize,
    out_ptr: *mut u8,
) -> usize {
    if nv_ptr.is_null() || out_ptr.is_null() {
        return 0;
    }
    let total = nv_len + 21;
    let nv = slice::from_raw_parts(nv_ptr, nv_len);
    let out = slice::from_raw_parts_mut(out_ptr, total);
    out[0..4].copy_from_slice(b"USET");
    out[4..8].copy_from_slice(&12u32.to_le_bytes());
    out[8..12].copy_from_slice(&(nv_len as u32).to_le_bytes());
    out[12..12 + nv_len].copy_from_slice(nv);
    let packed = (((model_id & 0x3F) << 10) | (version_ui & 0x3FF)) as u16;
    out[12 + nv_len..14 + nv_len].copy_from_slice(&packed.to_le_bytes());
    out[14 + nv_len..21 + nv_len].copy_from_slice(b"USERSET");
    total
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FwEntry {
    pub kind: u32,
    pub offset: u32,
    pub length: u32,
    pub model_id: u32,
    pub version: u32,
    pub extra: u32,
}

fn tag_to_kind(tag: &[u8]) -> Option<u32> {
    match tag {
        b"GPSD" => Some(KIND_GPSDB_LEGACY),
        b"GASD" => Some(KIND_GPSDB_AES),
        b"BLES" => Some(KIND_BLE),
        b"STUI" => Some(KIND_ST_UI),
        b"STDS" => Some(KIND_ST_DSP),
        b"STGP" => Some(KIND_ST_GPS),
        b"STSD" => Some(KIND_ST_SOUND),
        b"SUSD" => Some(KIND_SU_SOUND),
        b"N2UI" => Some(KIND_N2_UI),
        b"N2DS" => Some(KIND_N2_DSP),
        b"N2GP" => Some(KIND_N2_GPS),
        b"N3DS" => Some(KIND_N3_DSP),
        b"N3GP" => Some(KIND_N3_GPS),
        b"NMGF" => Some(KIND_NMGF),
        _ => None,
    }
}

pub fn parse_firmware_slice(data: &[u8]) -> Result<Vec<FwEntry>, i32> {
    if data.len() < 12 {
        return Err(-1);
    }

    // 1. Check standalone GPS DB footer (last 12 bytes: 4B POI + 4B YYYYMMDD + 4B tag)
    let tail = &data[data.len() - 12..];
    let footer_tag = &tail[8..12];
    let standalone_kind = match footer_tag {
        b"LRDB" | b"DFDB" | b"IRDB" => Some(KIND_GPSDB_LEGACY),
        b"AEUS" | b"AENZ" | b"AEIL" | b"AEEU" => Some(KIND_GPSDB_AES),
        _ => None,
    };
    if let Some(kind) = standalone_kind {
        let poi = read_u32_le(tail, 0);
        let ver = read_u32_le(tail, 4);
        let model_id = match footer_tag {
            b"AEEU" => 0xEC,
            b"AEIL" | b"IRDB" => 0xED,
            b"AEUS" | b"LRDB" => 0xEE,
            b"AENZ" | b"DFDB" => 0xEF,
            _ => 0,
        };
        return Ok(vec![FwEntry {
            kind,
            offset: 0,
            length: (data.len() - 12) as u32,
            model_id,
            version: ver,
            extra: poi,
        }]);
    }

    // 2. Combined firmware container: 12-byte legacy header
    let ui_len = read_u24_le(data, 0) as usize;
    let has_sound_hdr = data[3];
    let dsp_len = read_u32_le(data, 4) as usize;
    let gps_len = read_u32_le(data, 8) as usize;

    let mut pos = 12usize;
    let mut sound_len = 0usize;
    if has_sound_hdr == 1 {
        if pos + 12 > data.len() {
            return Err(-2);
        }
        sound_len = read_u32_le(data, pos) as usize;
        pos += 12;
    }

    let mut entries = Vec::new();

    let legacy_blocks: [(usize, u32, &[u8; 7]); 4] = [
        (ui_len, KIND_UI_LEGACY, b"DRSWMAI"),
        (dsp_len, KIND_DSP_LEGACY, b"DRSWDSP"),
        (gps_len, KIND_GPS_LEGACY, b"DRSWSUB"),
        (sound_len, KIND_SOUND_LEGACY, b"DRSWSDB"),
    ];

    for (blk_len, kind, magic) in legacy_blocks {
        if blk_len == 0 {
            continue;
        }
        if pos + blk_len + 9 > data.len() {
            return Err(-3);
        }
        let trailer = pos + blk_len;
        if &data[trailer + 2..trailer + 9] != magic {
            return Err(-4);
        }
        let packed = read_u16_le(data, trailer) as u32;
        entries.push(FwEntry {
            kind,
            offset: pos as u32,
            length: blk_len as u32,
            model_id: (packed >> 10) & 0x3F,
            version: packed & 0x3FF,
            extra: 0,
        });
        pos = trailer + 9;
    }

    // 3. Extended TLV blocks until EOF
    while pos + 12 <= data.len() {
        let tag = &data[pos..pos + 4];
        let Some(kind) = tag_to_kind(tag) else {
            break;
        };
        let meta_or_poi = read_u32_le(data, pos + 4);
        let blk_len = read_u32_le(data, pos + 8) as usize;
        pos += 12;

        if kind == KIND_GPSDB_LEGACY || kind == KIND_GPSDB_AES {
            // GPS DB extended block ends with 12B DB footer or 9B trailer
            if pos + blk_len + 9 <= data.len() {
                let t9 = pos + blk_len;
                let magic = &data[t9 + 2..t9 + 9];
                if magic == b"DRSWGDB" || magic == b"DRSWGAE" {
                    let ver = if blk_len >= 12 {
                        read_u32_le(data, pos + blk_len - 8)
                    } else {
                        0
                    };
                    let poi = if blk_len >= 12 {
                        read_u32_le(data, pos + blk_len - 12)
                    } else {
                        meta_or_poi
                    };
                    let packed = read_u16_le(data, t9) as u32;
                    entries.push(FwEntry {
                        kind,
                        offset: pos as u32,
                        length: blk_len as u32,
                        model_id: (packed >> 10) & 0x3F,
                        version: ver,
                        extra: poi,
                    });
                    pos = t9 + 9;
                    continue;
                }
            }
        }

        if pos + blk_len + 9 > data.len() {
            return Err(-5);
        }
        let trailer = pos + blk_len;
        let packed = read_u16_le(data, trailer) as u32;
        entries.push(FwEntry {
            kind,
            offset: pos as u32,
            length: blk_len as u32,
            model_id: (packed >> 10) & 0x3F,
            version: packed & 0x3FF,
            extra: meta_or_poi,
        });
        pos = trailer + 9;
    }

    if entries.is_empty() {
        return Err(-6);
    }
    Ok(entries)
}

#[no_mangle]
pub unsafe extern "C" fn parse_firmware_bin(
    ptr: *const u8,
    len: usize,
    out_entries: *mut u32,
    max_entries: usize,
) -> i32 {
    if ptr.is_null() || out_entries.is_null() {
        return -1;
    }
    let data = slice::from_raw_parts(ptr, len);
    match parse_firmware_slice(data) {
        Ok(entries) => {
            let count = entries.len().min(max_entries);
            let out = slice::from_raw_parts_mut(out_entries, count * 6);
            for (i, e) in entries.iter().take(count).enumerate() {
                let base = i * 6;
                out[base] = e.kind;
                out[base + 1] = e.offset;
                out[base + 2] = e.length;
                out[base + 3] = e.model_id;
                out[base + 4] = e.version;
                out[base + 5] = e.extra;
            }
            count as i32
        }
        Err(code) => code,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_checksum() {
        assert_eq!(checksum_bytes(&[0x12, 0x34, 0x56]), 0x12 ^ 0x34 ^ 0x56);
    }

    #[test]
    fn test_old_model_decoder_involution() {
        // Transpose is an involution on dibits when key == 0
        let orig = [0x1B, 0xE4, 0x39, 0xC6, 0x55, 0xAA, 0x0F, 0xF0];
        let mut buf = orig;
        old_model_decode_slice(0, &mut buf, 0, 8);
        old_model_decode_slice(0, &mut buf, 0, 8);
        assert_eq!(buf, orig);

        // With key = 0xE1, check exact dibit transpose + wrapping_sub
        let mut b2 = [0x00, 0x00, 0x00, 0x00];
        old_model_decode_slice(0xE1, &mut b2, 0, 4);
        assert_eq!(b2, [0x1F, 0x1F, 0x1F, 0x1F]);
    }

    #[test]
    fn test_speed_conversions() {
        assert_eq!(mph_to_kmph(0), 0);
        assert_eq!(mph_to_kmph(50), 80);
        assert_eq!(kmph_to_mph(80), 50);
    }

    #[test]
    fn test_k_and_ka_block_roundtrip() {
        let w = pack_k_block(3, 140, 2, 24050, 24180);
        assert_eq!(unpack_k_block_mode(w), 3);
        assert_eq!(unpack_k_block_strength(w), 140);
        assert_eq!(unpack_k_block_dir(w), 2);
        assert_eq!(unpack_k_block_min_freq(w), 24050);
        assert_eq!(unpack_k_block_max_freq(w), 24180);

        let ka = pack_ka_block(180, 34100, 34900);
        assert_eq!(unpack_ka_block_strength(ka), 180);
        assert_eq!(unpack_ka_block_min_freq(ka, 0), 34100);
        assert_eq!(unpack_ka_block_max_freq(ka, 0), 34900);
    }

    #[test]
    fn test_uset_roundtrip() {
        let nv = [1u8, 2, 3, 4, 5, 6, 7, 8];
        let mut out = vec![0u8; nv.len() + 21];
        let written = unsafe { build_uset(0x12, 144, nv.as_ptr(), nv.len(), out.as_mut_ptr()) };
        assert_eq!(written, 29);
        let mut meta = [0u32; 4];
        let rc = unsafe { parse_uset(out.as_ptr(), out.len(), meta.as_mut_ptr()) };
        assert_eq!(rc, 0);
        assert_eq!(meta, [0x12, 144, 12, 8]);
    }

    #[test]
    fn test_parse_standalone_gpsdb() {
        let mut file = vec![0xAAu8; 256];
        file.extend_from_slice(&1234u32.to_le_bytes());
        file.extend_from_slice(&20260401u32.to_le_bytes());
        file.extend_from_slice(b"AEUS");
        let entries = parse_firmware_slice(&file).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].kind, KIND_GPSDB_AES);
        assert_eq!(entries[0].length, 256);
        assert_eq!(entries[0].model_id, 0xEE);
        assert_eq!(entries[0].version, 20260401);
        assert_eq!(entries[0].extra, 1234);
    }

    #[test]
    fn test_parse_combined_fw_bin() {
        let mut bin = Vec::new();
        // 12B legacy header: ui=16, has_sound=0, dsp=0, gps=0
        bin.extend_from_slice(&[16, 0, 0, 0]);
        bin.extend_from_slice(&0u32.to_le_bytes());
        bin.extend_from_slice(&0u32.to_le_bytes());
        // UI payload + 9B trailer (model 0x12 = R8, ver 144)
        bin.extend_from_slice(&[0x11u8; 16]);
        let packed = ((0x12u16) << 10) | 144u16;
        bin.extend_from_slice(&packed.to_le_bytes());
        bin.extend_from_slice(b"DRSWMAI");
        // Extended TLV: BLES (32 bytes)
        bin.extend_from_slice(b"BLES");
        bin.extend_from_slice(&0u32.to_le_bytes());
        bin.extend_from_slice(&32u32.to_le_bytes());
        bin.extend_from_slice(&[0x22u8; 32]);
        let ble_packed = ((0x12u16) << 10) | 105u16;
        bin.extend_from_slice(&ble_packed.to_le_bytes());
        bin.extend_from_slice(b"DRSWBLE");

        let entries = parse_firmware_slice(&bin).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].kind, KIND_UI_LEGACY);
        assert_eq!(entries[0].model_id, 0x12);
        assert_eq!(entries[0].version, 144);
        assert_eq!(entries[1].kind, KIND_BLE);
        assert_eq!(entries[1].version, 105);
    }
}
