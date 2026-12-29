use crate::store::{self, Result};
use crate::{recovery, schedule::Maintenance};
use rusqlite::Connection;
use serde_json::{json, Value as V};
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

const MAX_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ENTRIES: usize = 20_000;
const CHUNK: usize = 65_536;

// ---- IEEE 802.3 CRC32 ------------------------------------------------------

struct Crc32(u32);

impl Crc32 {
    fn new() -> Self {
        Self(0xFFFF_FFFF)
    }
    fn update(&mut self, data: &[u8]) {
        let mut crc = self.0;
        for &b in data {
            crc ^= b as u32;
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
            }
        }
        self.0 = crc;
    }
    fn finalize(self) -> u32 {
        !self.0
    }
}

fn crc32_bytes(data: &[u8]) -> u32 {
    let mut c = Crc32::new();
    c.update(data);
    c.finalize()
}

// ---- Pure-Rust ZIP writer (Method 0 STORE, UTF-8 bit 11) -------------------

struct ZipCentralEntry {
    name: Vec<u8>,
    crc: u32,
    size: u32,
    offset: u32,
}

struct ZipWriter<W: Write + Seek> {
    out: W,
    entries: Vec<ZipCentralEntry>,
}

impl<W: Write + Seek> ZipWriter<W> {
    fn new(out: W) -> Self {
        Self {
            out,
            entries: Vec::new(),
        }
    }

    fn write_bytes(&mut self, name: &str, data: &[u8]) -> Result<()> {
        let offset = u32::try_from(self.out.stream_position()?)
            .map_err(|_| "迁移包超过 4 GB 限制")?;
        let size = u32::try_from(data.len()).map_err(|_| "单文件超过 4 GB 限制")?;
        let name_bytes = name.as_bytes();
        let name_len = u16::try_from(name_bytes.len()).map_err(|_| "文件名过长")?;
        let crc = crc32_bytes(data);

        // Local file header
        self.out.write_all(&0x0403_4b50u32.to_le_bytes())?;
        self.out.write_all(&20u16.to_le_bytes())?; // version needed 2.0
        self.out.write_all(&0x0800u16.to_le_bytes())?; // UTF-8 filename flag
        self.out.write_all(&0u16.to_le_bytes())?; // method: STORE
        self.out.write_all(&0u16.to_le_bytes())?; // mod time
        self.out.write_all(&0x5421u16.to_le_bytes())?; // mod date
        self.out.write_all(&crc.to_le_bytes())?;
        self.out.write_all(&size.to_le_bytes())?;
        self.out.write_all(&size.to_le_bytes())?;
        self.out.write_all(&name_len.to_le_bytes())?;
        self.out.write_all(&0u16.to_le_bytes())?; // extra len
        self.out.write_all(name_bytes)?;
        self.out.write_all(data)?;

        self.entries.push(ZipCentralEntry {
            name: name_bytes.to_vec(),
            crc,
            size,
            offset,
        });
        Ok(())
    }

    fn write_file(&mut self, name: &str, path: &Path) -> Result<()> {
        let mut src = File::open(path)?;
        let len = src.metadata()?.len();
        let size = u32::try_from(len).map_err(|_| "单文件超过 4 GB 限制")?;
        let offset = u32::try_from(self.out.stream_position()?)
            .map_err(|_| "迁移包超过 4 GB 限制")?;
        let name_bytes = name.as_bytes();
        let name_len = u16::try_from(name_bytes.len()).map_err(|_| "文件名过长")?;

        // Write header with placeholder CRC (patched right after streaming).
        self.out.write_all(&0x0403_4b50u32.to_le_bytes())?;
        self.out.write_all(&20u16.to_le_bytes())?;
        self.out.write_all(&0x0800u16.to_le_bytes())?;
        self.out.write_all(&0u16.to_le_bytes())?;
        self.out.write_all(&0u16.to_le_bytes())?;
        self.out.write_all(&0x5421u16.to_le_bytes())?;
        let crc_pos = self.out.stream_position()?;
        self.out.write_all(&0u32.to_le_bytes())?;
        self.out.write_all(&size.to_le_bytes())?;
        self.out.write_all(&size.to_le_bytes())?;
        self.out.write_all(&name_len.to_le_bytes())?;
        self.out.write_all(&0u16.to_le_bytes())?;
        self.out.write_all(name_bytes)?;

        let mut buf = vec![0u8; CHUNK];
        let mut crc = Crc32::new();
        let mut written: u64 = 0;
        loop {
            let n = src.read(&mut buf)?;
            if n == 0 {
                break;
            }
            crc.update(&buf[..n]);
            self.out.write_all(&buf[..n])?;
            written += n as u64;
        }
        if written != len {
            return Err("打包文件时内容长度变化，请重试".into());
        }
        let end_pos = self.out.stream_position()?;
        let final_crc = crc.finalize();
        self.out.seek(SeekFrom::Start(crc_pos))?;
        self.out.write_all(&final_crc.to_le_bytes())?;
        self.out.seek(SeekFrom::Start(end_pos))?;

        self.entries.push(ZipCentralEntry {
            name: name_bytes.to_vec(),
            crc: final_crc,
            size,
            offset,
        });
        Ok(())
    }

    fn finish(mut self) -> Result<()> {
        let cd_offset = u32::try_from(self.out.stream_position()?)
            .map_err(|_| "迁移包超过 4 GB 限制")?;
        for e in &self.entries {
            let name_len = u16::try_from(e.name.len()).map_err(|_| "文件名过长")?;
            self.out.write_all(&0x0201_4b50u32.to_le_bytes())?;
            self.out.write_all(&20u16.to_le_bytes())?; // version made by
            self.out.write_all(&20u16.to_le_bytes())?; // version needed
            self.out.write_all(&0x0800u16.to_le_bytes())?; // UTF-8 flag
            self.out.write_all(&0u16.to_le_bytes())?; // STORE
            self.out.write_all(&0u16.to_le_bytes())?;
            self.out.write_all(&0x5421u16.to_le_bytes())?;
            self.out.write_all(&e.crc.to_le_bytes())?;
            self.out.write_all(&e.size.to_le_bytes())?;
            self.out.write_all(&e.size.to_le_bytes())?;
            self.out.write_all(&name_len.to_le_bytes())?;
            self.out.write_all(&0u16.to_le_bytes())?; // extra
            self.out.write_all(&0u16.to_le_bytes())?; // comment
            self.out.write_all(&0u16.to_le_bytes())?; // disk start
            self.out.write_all(&0u16.to_le_bytes())?; // internal attr
            self.out.write_all(&0u32.to_le_bytes())?; // external attr
            self.out.write_all(&e.offset.to_le_bytes())?;
            self.out.write_all(&e.name)?;
        }
        let cd_end = self.out.stream_position()?;
        let cd_size = u32::try_from(cd_end - cd_offset as u64)
            .map_err(|_| "中央目录过大")?;
        let count = u16::try_from(self.entries.len()).map_err(|_| "压缩包条目过多")?;

        // End of central directory record
        self.out.write_all(&0x0605_4b50u32.to_le_bytes())?;
        self.out.write_all(&0u16.to_le_bytes())?;
        self.out.write_all(&0u16.to_le_bytes())?;
        self.out.write_all(&count.to_le_bytes())?;
        self.out.write_all(&count.to_le_bytes())?;
        self.out.write_all(&cd_size.to_le_bytes())?;
        self.out.write_all(&cd_offset.to_le_bytes())?;
        self.out.write_all(&0u16.to_le_bytes())?;
        self.out.flush()?;
        Ok(())
    }
}

// ---- Pure-Rust RFC 1951 Inflate (for DEFLATE method 8 ZIPs) ----------------

struct BitReader<'a> {
    data: &'a [u8],
    pos: usize,
    bit_buf: u64,
    bit_count: u32,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self {
            data,
            pos: 0,
            bit_buf: 0,
            bit_count: 0,
        }
    }
    fn ensure(&mut self, n: u32) -> Result<()> {
        while self.bit_count < n {
            if self.pos >= self.data.len() {
                return Err("DEFLATE 数据意外结束".into());
            }
            self.bit_buf |= (self.data[self.pos] as u64) << self.bit_count;
            self.pos += 1;
            self.bit_count += 8;
        }
        Ok(())
    }
    fn read_bits(&mut self, n: u32) -> Result<u32> {
        if n == 0 {
            return Ok(0);
        }
        self.ensure(n)?;
        let val = (self.bit_buf & ((1u64 << n) - 1)) as u32;
        self.bit_buf >>= n;
        self.bit_count -= n;
        Ok(val)
    }
    fn align_byte(&mut self) {
        let drop = self.bit_count & 7;
        self.bit_buf >>= drop;
        self.bit_count -= drop;
    }
    fn read_u16_aligned(&mut self) -> Result<u16> {
        self.align_byte();
        let lo = self.read_bits(8)? as u16;
        let hi = self.read_bits(8)? as u16;
        Ok(lo | (hi << 8))
    }
    fn read_bytes_aligned(&mut self, n: usize, dst: &mut Vec<u8>) -> Result<()> {
        self.align_byte();
        let mut left = n;
        while left > 0 && self.bit_count >= 8 {
            dst.push((self.bit_buf & 0xFF) as u8);
            self.bit_buf >>= 8;
            self.bit_count -= 8;
            left -= 1;
        }
        if self.pos + left > self.data.len() {
            return Err("DEFLATE 原始块长度越界".into());
        }
        dst.extend_from_slice(&self.data[self.pos..self.pos + left]);
        self.pos += left;
        Ok(())
    }
}

struct Huffman {
    counts: [u16; 16],
    symbols: Vec<u16>,
}

impl Huffman {
    fn from_lengths(lengths: &[u8]) -> Result<Self> {
        let mut counts = [0u16; 16];
        for &len in lengths {
            if len as usize >= 16 {
                return Err("无效的 Huffman 码长".into());
            }
            if len > 0 {
                counts[len as usize] += 1;
            }
        }
        let mut left: i32 = 1;
        for bits in 1..16 {
            left = (left << 1) - counts[bits] as i32;
            if left < 0 {
                return Err("Huffman 码表过载".into());
            }
        }
        let mut offsets = [0u16; 16];
        let mut total = 0u16;
        for bits in 1..16 {
            offsets[bits] = total;
            total += counts[bits];
        }
        let mut symbols = vec![0u16; total as usize];
        for (sym, &len) in lengths.iter().enumerate() {
            if len > 0 {
                let idx = offsets[len as usize] as usize;
                symbols[idx] = sym as u16;
                offsets[len as usize] += 1;
            }
        }
        Ok(Self { counts, symbols })
    }

    fn decode(&self, br: &mut BitReader<'_>) -> Result<u16> {
        let mut code: i32 = 0;
        let mut first: i32 = 0;
        let mut index: i32 = 0;
        for bits in 1..16 {
            code |= br.read_bits(1)? as i32;
            let count = self.counts[bits] as i32;
            if code - count < first {
                return Ok(self.symbols[(index + (code - first)) as usize]);
            }
            index += count;
            first = (first + count) << 1;
            code <<= 1;
        }
        Err("无效的 Huffman 编码".into())
    }
}

fn fixed_trees() -> Result<(Huffman, Huffman)> {
    let mut lit = [0u8; 288];
    for i in 0..=143 {
        lit[i] = 8;
    }
    for i in 144..=255 {
        lit[i] = 9;
    }
    for i in 256..=279 {
        lit[i] = 7;
    }
    for i in 280..=287 {
        lit[i] = 8;
    }
    let dist = [5u8; 32];
    Ok((Huffman::from_lengths(&lit)?, Huffman::from_lengths(&dist)?))
}

fn inflate_limited(input: &[u8], max_out: usize) -> Result<Vec<u8>> {
    const LEN_BASE: [usize; 29] = [
        3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99,
        115, 131, 163, 195, 227, 258,
    ];
    const LEN_EXTRA: [u32; 29] = [
        0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
    ];
    const DIST_BASE: [usize; 30] = [
        1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025,
        1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
    ];
    const DIST_EXTRA: [u32; 30] = [
        0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12,
        12, 13, 13,
    ];
    const CL_ORDER: [usize; 19] = [
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
    ];

    let mut br = BitReader::new(input);
    let mut out = Vec::new();
    let fixed = fixed_trees()?;

    loop {
        let bfinal = br.read_bits(1)?;
        let btype = br.read_bits(2)?;
        match btype {
            0 => {
                let len = br.read_u16_aligned()?;
                let nlen = br.read_u16_aligned()?;
                if len != !nlen {
                    return Err("DEFLATE 原始块校验失败".into());
                }
                if out.len().saturating_add(len as usize) > max_out {
                    return Err("迁移包解压数据超过 512 MB 上限".into());
                }
                br.read_bytes_aligned(len as usize, &mut out)?;
            }
            1 | 2 => {
                let dyn_trees;
                let (lit_tree, dist_tree) = if btype == 1 {
                    (&fixed.0, &fixed.1)
                } else {
                    let hlit = br.read_bits(5)? as usize + 257;
                    let hdist = br.read_bits(5)? as usize + 1;
                    let hclen = br.read_bits(4)? as usize + 4;
                    if hlit > 286 || hdist > 30 {
                        return Err("DEFLATE 动态码表头无效".into());
                    }
                    let mut cl_lens = [0u8; 19];
                    for i in 0..hclen {
                        cl_lens[CL_ORDER[i]] = br.read_bits(3)? as u8;
                    }
                    let cl_tree = Huffman::from_lengths(&cl_lens)?;
                    let total = hlit + hdist;
                    let mut lens = Vec::with_capacity(total);
                    while lens.len() < total {
                        let sym = cl_tree.decode(&mut br)?;
                        match sym {
                            0..=15 => lens.push(sym as u8),
                            16 => {
                                let prev = *lens.last().ok_or("DEFLATE 码长重复缺少前值")?;
                                let rep = br.read_bits(2)? as usize + 3;
                                if lens.len() + rep > total {
                                    return Err("DEFLATE 码长超出范围".into());
                                }
                                lens.resize(lens.len() + rep, prev);
                            }
                            17 => {
                                let rep = br.read_bits(3)? as usize + 3;
                                if lens.len() + rep > total {
                                    return Err("DEFLATE 码长超出范围".into());
                                }
                                lens.resize(lens.len() + rep, 0);
                            }
                            18 => {
                                let rep = br.read_bits(7)? as usize + 11;
                                if lens.len() + rep > total {
                                    return Err("DEFLATE 码长超出范围".into());
                                }
                                lens.resize(lens.len() + rep, 0);
                            }
                            _ => return Err("DEFLATE 码长符号无效".into()),
                        }
                    }
                    dyn_trees = (
                        Huffman::from_lengths(&lens[..hlit])?,
                        Huffman::from_lengths(&lens[hlit..])?,
                    );
                    (&dyn_trees.0, &dyn_trees.1)
                };

                loop {
                    let sym = lit_tree.decode(&mut br)?;
                    if sym < 256 {
                        if out.len() >= max_out {
                            return Err("迁移包解压数据超过 512 MB 上限".into());
                        }
                        out.push(sym as u8);
                    } else if sym == 256 {
                        break;
                    } else {
                        let lidx = (sym as usize).checked_sub(257).ok_or("无效长度符号")?;
                        if lidx >= LEN_BASE.len() {
                            return Err("无效长度符号".into());
                        }
                        let length = LEN_BASE[lidx] + br.read_bits(LEN_EXTRA[lidx])? as usize;
                        let didx = dist_tree.decode(&mut br)? as usize;
                        if didx >= DIST_BASE.len() {
                            return Err("无效距离符号".into());
                        }
                        let dist = DIST_BASE[didx] + br.read_bits(DIST_EXTRA[didx])? as usize;
                        if dist == 0 || dist > out.len() {
                            return Err("DEFLATE 回溯距离越界".into());
                        }
                        if out.len().saturating_add(length) > max_out {
                            return Err("迁移包解压数据超过 512 MB 上限".into());
                        }
                        for _ in 0..length {
                            let b = out[out.len() - dist];
                            out.push(b);
                        }
                    }
                }
            }
            _ => return Err("无效的 DEFLATE 块类型".into()),
        }
        if bfinal != 0 {
            break;
        }
    }
    Ok(out)
}

// ---- Pure-Rust ZIP reader --------------------------------------------------

#[derive(Clone)]
struct ZipEntry {
    name: String,
    method: u16,
    crc: u32,
    comp_size: u64,
    uncomp_size: u64,
    local_offset: u64,
    is_symlink: bool,
    is_dir: bool,
}

struct ZipArchive {
    file: File,
    entries: Vec<ZipEntry>,
}

fn u16_le(b: &[u8]) -> u16 {
    u16::from_le_bytes([b[0], b[1]])
}
fn u32_le(b: &[u8]) -> u32 {
    u32::from_le_bytes([b[0], b[1], b[2], b[3]])
}

impl ZipArchive {
    fn open(path: &Path) -> Result<Self> {
        let mut file = File::open(path)?;
        let len = file.metadata()?.len();
        if len < 22 {
            return Err("压缩包格式损坏".into());
        }
        let search_len = len.min(65_557) as usize;
        file.seek(SeekFrom::Start(len - search_len as u64))?;
        let mut tail = vec![0u8; search_len];
        file.read_exact(&mut tail)?;
        let mut eocd_pos = None;
        for i in (0..=search_len - 22).rev() {
            if u32_le(&tail[i..i + 4]) == 0x0605_4b50 {
                let comment_len = u16_le(&tail[i + 20..i + 22]) as usize;
                if i + 22 + comment_len == search_len {
                    eocd_pos = Some(i);
                    break;
                }
            }
        }
        let pos = eocd_pos.ok_or("不是有效的 ZIP 压缩包")?;
        let total_entries = u16_le(&tail[pos + 10..pos + 12]) as usize;
        let cd_size = u32_le(&tail[pos + 12..pos + 16]) as u64;
        let cd_offset = u32_le(&tail[pos + 16..pos + 20]) as u64;
        if cd_offset + cd_size > len {
            return Err("压缩包目录结构损坏".into());
        }
        file.seek(SeekFrom::Start(cd_offset))?;
        let mut cd = vec![0u8; cd_size as usize];
        file.read_exact(&mut cd)?;

        let mut entries = Vec::with_capacity(total_entries);
        let mut cur = 0usize;
        while cur < cd.len() {
            if cur + 46 > cd.len() || u32_le(&cd[cur..cur + 4]) != 0x0201_4b50 {
                return Err("压缩包中央目录项损坏".into());
            }
            let ver_made = u16_le(&cd[cur + 4..cur + 6]);
            let method = u16_le(&cd[cur + 10..cur + 12]);
            let crc = u32_le(&cd[cur + 16..cur + 20]);
            let comp_size = u32_le(&cd[cur + 20..cur + 24]) as u64;
            let uncomp_size = u32_le(&cd[cur + 24..cur + 28]) as u64;
            let name_len = u16_le(&cd[cur + 28..cur + 30]) as usize;
            let extra_len = u16_le(&cd[cur + 30..cur + 32]) as usize;
            let comment_len = u16_le(&cd[cur + 32..cur + 34]) as usize;
            let ext_attr = u32_le(&cd[cur + 38..cur + 42]);
            let local_offset = u32_le(&cd[cur + 42..cur + 46]) as u64;
            let end = cur + 46 + name_len + extra_len + comment_len;
            if end > cd.len() {
                return Err("压缩包中央目录项越界".into());
            }
            let name = String::from_utf8(cd[cur + 46..cur + 46 + name_len].to_vec())
                .map_err(|_| "压缩包包含非 UTF-8 文件名")?;
            let unix_mode = (ext_attr >> 16) & 0o170000;
            let is_symlink = (ver_made >> 8) == 3 && unix_mode == 0o120000;
            let is_dir = name.ends_with('/');
            entries.push(ZipEntry {
                name,
                method,
                crc,
                comp_size,
                uncomp_size,
                local_offset,
                is_symlink,
                is_dir,
            });
            cur = end;
        }
        Ok(Self { file, entries })
    }

    fn seek_data(&mut self, e: &ZipEntry) -> Result<()> {
        self.file.seek(SeekFrom::Start(e.local_offset))?;
        let mut hdr = [0u8; 30];
        self.file.read_exact(&mut hdr)?;
        if u32_le(&hdr[0..4]) != 0x0403_4b50 {
            return Err("压缩包本地文件头损坏".into());
        }
        let name_len = u16_le(&hdr[26..28]) as u64;
        let extra_len = u16_le(&hdr[28..30]) as u64;
        self.file
            .seek(SeekFrom::Start(e.local_offset + 30 + name_len + extra_len))?;
        Ok(())
    }

    fn read_entry(&mut self, e: &ZipEntry, max_bytes: usize) -> Result<Vec<u8>> {
        if e.uncomp_size as usize > max_bytes || e.comp_size > MAX_BYTES {
            return Err("迁移包解压数据超过上限".into());
        }
        self.seek_data(e)?;
        let mut raw = vec![0u8; e.comp_size as usize];
        self.file.read_exact(&mut raw)?;
        let data = match e.method {
            0 => raw,
            8 => inflate_limited(&raw, max_bytes)?,
            m => return Err(format!("不支持的压缩方式 {}", m).into()),
        };
        if data.len() as u64 != e.uncomp_size || crc32_bytes(&data) != e.crc {
            return Err(format!("压缩包文件 {} 校验失败", e.name).into());
        }
        Ok(data)
    }

    fn extract_to_file(&mut self, e: &ZipEntry, dst: &Path, remaining: &mut u64) -> Result<()> {
        if e.uncomp_size > *remaining {
            return Err("迁移包解压数据超过 512 MB 上限".into());
        }
        self.seek_data(e)?;
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut out = File::create(dst)?;
        match e.method {
            0 => {
                let mut left = e.comp_size;
                let mut buf = vec![0u8; CHUNK];
                let mut crc = Crc32::new();
                while left > 0 {
                    let want = (left as usize).min(buf.len());
                    self.file.read_exact(&mut buf[..want])?;
                    if want as u64 > *remaining {
                        return Err("迁移包解压数据超过 512 MB 上限".into());
                    }
                    *remaining -= want as u64;
                    crc.update(&buf[..want]);
                    out.write_all(&buf[..want])?;
                    left -= want as u64;
                }
                if crc.finalize() != e.crc {
                    return Err(format!("压缩包文件 {} 校验失败", e.name).into());
                }
            }
            8 => {
                if e.comp_size > MAX_BYTES {
                    return Err("迁移包解压数据超过 512 MB 上限".into());
                }
                let limit = (*remaining).min(usize::MAX as u64) as usize;
                let mut comp = vec![0u8; e.comp_size as usize];
                self.file.read_exact(&mut comp)?;
                let data = inflate_limited(&comp, limit)?;
                if data.len() as u64 != e.uncomp_size || crc32_bytes(&data) != e.crc {
                    return Err(format!("压缩包文件 {} 校验失败", e.name).into());
                }
                *remaining -= data.len() as u64;
                out.write_all(&data)?;
            }
            m => return Err(format!("不支持的压缩方式 {}", m).into()),
        }
        out.flush()?;
        Ok(())
    }
}

// ---- Path & directory helpers ----------------------------------------------

fn safe_zip_rel(raw: &str) -> Result<String> {
    if raw.is_empty()
        || raw.contains('\\')
        || raw.starts_with('/')
        || raw.contains(':')
        || raw.contains('\0')
    {
        return Err("压缩包包含非法路径".into());
    }
    let parts: Vec<&str> = raw.split('/').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() || parts.iter().any(|&p| p == "." || p == "..") {
        return Err("压缩包包含越界路径".into());
    }
    Ok(parts.join("/"))
}

struct TempDirGuard(PathBuf);
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn pack_vault<W: Write + Seek>(
    writer: &mut ZipWriter<W>,
    vault_root: &Path,
    cur: &Path,
) -> Result<()> {
    if !cur.is_dir() {
        return Ok(());
    }
    let mut entries = fs::read_dir(cur)?.collect::<io::Result<Vec<_>>>()?;
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            continue;
        }
        let p = entry.path();
        if kind.is_dir() {
            pack_vault(writer, vault_root, &p)?;
        } else if kind.is_file() {
            let rel = p
                .strip_prefix(vault_root)
                .map_err(|_| "知识库路径异常")?;
            let rel_str = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            writer.write_file(&format!("profile/vault/{}", rel_str), &p)?;
        }
    }
    Ok(())
}

// ---- Public export / import / picker API -----------------------------------

pub fn export_portable(
    app_root: &Path,
    profile: &Path,
    db: &Path,
    backups: &Path,
    include_originals: bool,
) -> Result<V> {
    export_portable_inner(app_root, profile, db, backups, include_originals)
        .map_err(|e| recovery::format_error_with_dir("portable", e, Some(backups)))
}

fn export_portable_inner(
    app_root: &Path,
    profile: &Path,
    db: &Path,
    backups: &Path,
    include_originals: bool,
) -> Result<V> {
    store::check_backup_dir(profile, backups)?;
    let stamp = store::now();
    let snap = backups.join(format!("portable-{}.db.tmp", stamp));
    let part = backups.join(format!("portable-{}.zip.part", stamp));
    let dst = backups.join(format!("portable-{}.zip", stamp));

    store::snapshot(db, &snap)?;
    let manifest = json!({
        "format": "study-portable-2",
        "source": "desktop",
        "schema": 2,
        "createdAt": stamp,
        "dbPath": "profile/data/ismism.db",
        "vaultPath": "profile/vault"
    });

    let write_res: Result<()> = (|| {
        {
            let mut sql = String::from(
                "DROP TABLE IF EXISTS translation_cache;
                 DROP TABLE IF EXISTS plugin_storage;
                 PRAGMA user_version = 2;",
            );
            if !include_originals {
                sql.push_str(" DROP TABLE IF EXISTS epub_originals;");
            }
            sql.push_str(" VACUUM;");
            Connection::open(&snap)?.execute_batch(&sql)?;
        }
        let out = File::create(&part)?;
        let mut zw = ZipWriter::new(out);
        zw.write_bytes("manifest.json", manifest.to_string().as_bytes())?;
        zw.write_file("profile/data/ismism.db", &snap)?;

        let vault = profile.join("vault");
        pack_vault(&mut zw, &vault, &vault)?;
        if zw.entries.len() - 1 > MAX_ENTRIES {
            return Err("迁移包数据条目超过上限，请先使用数据库备份".into());
        }

        let exe_candidate = app_root.join("StudyReader.exe");
        let exe_path = if exe_candidate.is_file() {
            Some(exe_candidate)
        } else {
            std::env::current_exe().ok().filter(|p| p.is_file())
        };
        if let Some(exe) = exe_path {
            zw.write_file("StudyReader.exe", &exe)?;
        }
        let marker = app_root.join("study-root");
        if marker.is_file() {
            zw.write_file("study-root", &marker)?;
        }
        zw.finish()?;

        // Integrity check: parse central directory and verify manifest + DB CRC.
        if part.metadata()?.len() > MAX_BYTES {
            return Err("迁移包超过 512 MiB，请先使用数据库备份".into());
        }
        let mut verify_zip = ZipArchive::open(&part)?;
        let mf_entry = verify_zip
            .entries
            .iter()
            .find(|e| e.name == "manifest.json")
            .cloned()
            .ok_or("迁移包校验失败：缺少 manifest.json")?;
        let _ = verify_zip.read_entry(&mf_entry, 1024 * 1024)?;
        let db_entry = verify_zip
            .entries
            .iter()
            .find(|e| e.name == "profile/data/ismism.db")
            .cloned()
            .ok_or("迁移包校验失败：缺少数据库")?;
        let mut rem = MAX_BYTES;
        let check_tmp = backups.join(format!("verify-{}.db.tmp", store::key()));
        let check_res = verify_zip.extract_to_file(&db_entry, &check_tmp, &mut rem);
        let _ = fs::remove_file(&check_tmp);
        check_res?;

        fs::rename(&part, &dst)?;
        Ok(())
    })();

    let _ = fs::remove_file(&snap);
    if write_res.is_err() {
        let _ = fs::remove_file(&part);
    }
    write_res?;

    let name = dst
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string();
    Ok(json!({
        "path": dst,
        "name": name,
        "manifest": manifest
    }))
}

pub fn import_portable(
    zip_path: &Path,
    profile: &Path,
    db: &Path,
    backups: &Path,
    jobs: &mut Maintenance,
) -> Result<V> {
    import_portable_inner(zip_path, profile, db, backups, jobs)
        .map_err(|e| recovery::format_error_with_dir("import_portable", e, Some(backups)))
}

fn import_portable_inner(
    zip_path: &Path,
    profile: &Path,
    db: &Path,
    backups: &Path,
    jobs: &mut Maintenance,
) -> Result<V> {
    if !zip_path.is_file() {
        return Err("找不到指定的迁移包文件".into());
    }
    if fs::metadata(zip_path)?.len() > MAX_BYTES {
        return Err("迁移包超过 512 MB 上限".into());
    }
    let mut zip = ZipArchive::open(zip_path)?;
    let mut source = "legacy".to_string();
    let (db_rel, vault_rel) = if let Some(mf_entry) = zip
        .entries
        .iter()
        .find(|e| e.name == "manifest.json")
        .cloned()
    {
        let raw = zip.read_entry(&mf_entry, 1024 * 1024)?;
        let mf: V = serde_json::from_slice(&raw)?;
        if mf["format"].as_str() != Some("study-portable-2") {
            return Err("不支持的迁移包格式".into());
        }
        let d = safe_zip_rel(mf["dbPath"].as_str().ok_or("manifest 缺少 dbPath")?)?;
        let v = safe_zip_rel(mf["vaultPath"].as_str().ok_or("manifest 缺少 vaultPath")?)?;
        source = mf["source"].as_str().unwrap_or("unknown").to_string();
        (d, v)
    } else if zip.entries.iter().any(|e| e.name == "data/ismism.db") {
        ("data/ismism.db".to_string(), "vault".to_string())
    } else if zip.entries.iter().any(|e| e.name == "profile/data/ismism.db") {
        (
            "profile/data/ismism.db".to_string(),
            "profile/vault".to_string(),
        )
    } else {
        return Err("迁移包缺少数据库文件".into());
    };

    let vault_prefix = format!("{}/", vault_rel.trim_end_matches('/'));
    let subset: Vec<ZipEntry> = zip
        .entries
        .iter()
        .filter(|e| e.name == db_rel || e.name.starts_with(&vault_prefix))
        .cloned()
        .collect();
    if subset.len() > MAX_ENTRIES {
        return Err("迁移包数据条目超过上限".into());
    }
    for e in &subset {
        if e.is_symlink {
            return Err("迁移包包含不支持的符号链接".into());
        }
    }

    let staging = profile.join(format!("data/import-{}", store::key()));
    fs::create_dir_all(staging.join("vault"))?;
    let _guard = TempDirGuard(staging.clone());
    let tmp_db = staging.join("ismism.db");
    let tmp_vault = staging.join("vault");
    let mut remaining = MAX_BYTES;
    let mut got_db = false;

    for e in &subset {
        if e.is_dir {
            let rel_dir = e.name[vault_prefix.len()..].trim_end_matches('/');
            if !rel_dir.is_empty() {
                let safe = safe_zip_rel(rel_dir)?;
                fs::create_dir_all(tmp_vault.join(&safe))?;
            }
            continue;
        }
        if e.name == db_rel {
            zip.extract_to_file(e, &tmp_db, &mut remaining)?;
            got_db = true;
        } else {
            let rel = safe_zip_rel(&e.name[vault_prefix.len()..])?;
            zip.extract_to_file(e, &tmp_vault.join(&rel), &mut remaining)?;
        }
    }

    if !got_db || !tmp_db.is_file() {
        return Err("迁移包缺少有效的数据库文件".into());
    }
    recovery::install(profile, db, backups, &tmp_db, Some(&tmp_vault), jobs)?;
    Ok(json!({ "source": source }))
}

// ---- Native Windows ZIP file picker (comdlg32 GetOpenFileNameW) ------------

#[cfg(windows)]
#[repr(C)]
struct OpenFileNameW {
    l_struct_size: u32,
    hwnd_owner: *mut std::ffi::c_void,
    h_instance: *mut std::ffi::c_void,
    lpstr_filter: *const u16,
    lpstr_custom_filter: *mut u16,
    n_max_cust_filter: u32,
    n_filter_index: u32,
    lpstr_file: *mut u16,
    n_max_file: u32,
    lpstr_file_title: *mut u16,
    n_max_file_title: u32,
    lpstr_initial_dir: *const u16,
    lpstr_title: *const u16,
    flags: u32,
    n_file_offset: u16,
    n_file_extension: u16,
    lpstr_def_ext: *const u16,
    l_cust_data: isize,
    lpfn_hook: *const std::ffi::c_void,
    lp_template_name: *const u16,
    pv_reserved: *mut std::ffi::c_void,
    dw_reserved: u32,
    flags_ex: u32,
}

#[cfg(windows)]
#[link(name = "comdlg32")]
extern "system" {
    fn GetOpenFileNameW(lpofn: *mut OpenFileNameW) -> i32;
}

pub fn pick_zip() -> Result<Option<PathBuf>> {
    if let Ok(over) = std::env::var("STUDY_PICK_PORTABLE") {
        let trimmed = over.trim();
        return Ok(if trimmed.is_empty() {
            None
        } else {
            Some(PathBuf::from(trimmed))
        });
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let to_wide = |s: &str| -> Vec<u16> {
            std::ffi::OsStr::new(s)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
        };
        let mut filter: Vec<u16> = Vec::new();
        for part in ["迁移包 (*.zip)", "*.zip", "所有文件 (*.*)", "*.*"] {
            filter.extend(std::ffi::OsStr::new(part).encode_wide());
            filter.push(0);
        }
        filter.push(0);
        let title = to_wide("选择书房迁移包 (.zip)");
        let def_ext = to_wide("zip");
        let mut file_buf = vec![0u16; 4096];
        let mut ofn = OpenFileNameW {
            l_struct_size: std::mem::size_of::<OpenFileNameW>() as u32,
            hwnd_owner: std::ptr::null_mut(),
            h_instance: std::ptr::null_mut(),
            lpstr_filter: filter.as_ptr(),
            lpstr_custom_filter: std::ptr::null_mut(),
            n_max_cust_filter: 0,
            n_filter_index: 1,
            lpstr_file: file_buf.as_mut_ptr(),
            n_max_file: file_buf.len() as u32,
            lpstr_file_title: std::ptr::null_mut(),
            n_max_file_title: 0,
            lpstr_initial_dir: std::ptr::null(),
            lpstr_title: title.as_ptr(),
            flags: 0x0000_1000 | 0x0000_0800 | 0x0000_0008, // FILEMUSTEXIST | PATHMUSTEXIST | NOCHANGEDIR
            n_file_offset: 0,
            n_file_extension: 0,
            lpstr_def_ext: def_ext.as_ptr(),
            l_cust_data: 0,
            lpfn_hook: std::ptr::null(),
            lp_template_name: std::ptr::null(),
            pv_reserved: std::ptr::null_mut(),
            dw_reserved: 0,
            flags_ex: 0,
        };
        let ok = unsafe { GetOpenFileNameW(&mut ofn) };
        if ok == 0 {
            return Ok(None);
        }
        let end = file_buf
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(file_buf.len());
        let selected = String::from_utf16(&file_buf[..end])
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "路径编码无效"))?;
        Ok(Some(PathBuf::from(selected)))
    }
    #[cfg(not(windows))]
    {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_profile(label: &str) -> Result<(PathBuf, PathBuf, PathBuf)> {
        let root = std::env::temp_dir().join(format!("portable-test-{}-{}", label, store::key()));
        let profile = root.join("profile");
        fs::create_dir_all(profile.join("data/backups"))?;
        fs::create_dir_all(profile.join("vault/02-阅读笔记"))?;
        let db = profile.join("data/ismism.db");
        let mut conn = Connection::open(&db)?;
        conn.execute_batch(
            "PRAGMA user_version=2;
            CREATE TABLE versions(seq integer primary key,id text,doc text);
            CREATE TABLE files(id text primary key,path text,hash text,rev integer);
            CREATE TABLE generated(path text primary key,hash text);
            CREATE TABLE app_state(key TEXT PRIMARY KEY,val TEXT NOT NULL,updated_at INTEGER NOT NULL);
            CREATE TABLE books(id text primary key,meta text not null,cover text,source text,etag text,selection text,stamp text);
            CREATE TABLE chapters(id text primary key,book text not null,ord integer,title text,source text,checksum text,body text,plain text);",
        )?;
        store::save(
            &mut conn,
            &[
                json!({"id":"first","kind":"layer","title":"第一遍阅读","visible":true,"opacity":80}),
                json!({"id":"n1","kind":"note","layer":"first","title":label,"text":"正文内容"}),
            ],
        )?;
        store::state_set(&mut conn, &json!({"favorites":["ch1"]}), "replace")?;
        fs::write(
            profile.join("vault/02-阅读笔记/笔记.md"),
            format!("# {}\n内容", label),
        )?;
        Ok((root, profile, db))
    }

    #[test]
    fn export_and_import_roundtrip() -> Result<()> {
        let (root_a, prof_a, db_a) = make_profile("source-a")?;
        let (root_b, prof_b, db_b) = make_profile("target-b")?;
        // A parent directory of the vault is a valid backup destination.
        let backups_a = prof_a.clone();
        let backups_b = prof_b.join("data/backups");

        let exported = export_portable(&root_a, &prof_a, &db_a, &backups_a,false)?;
        let zip_path = PathBuf::from(exported["path"].as_str().unwrap());
        assert!(zip_path.is_file());
        assert_eq!(exported["manifest"]["format"], "study-portable-2");

        let mut jobs = Maintenance::open(&prof_b)?;
        let imported = import_portable(&zip_path, &prof_b, &db_b, &backups_b, &mut jobs)?;
        assert_eq!(jobs.status()["schedule"]["restored"], true);
        assert_eq!(imported["source"], "desktop");

        let conn_b = store::readonly(&db_b)?;
        let docs = store::latest(&conn_b)?;
        assert_eq!(docs["n1"]["title"], "source-a");
        assert_eq!(store::read_state(&conn_b)?["favorites"], json!(["ch1"]));
        let md = fs::read_to_string(prof_b.join("vault/02-阅读笔记/笔记.md"))?;
        assert!(md.contains("source-a"));

        // Verify pre-import backups were created.
        assert!(fs::read_dir(&backups_b)?.flatten().any(|e| {
            let n = e.file_name().to_string_lossy().to_string();
            n.starts_with("before-import-") && n.ends_with(".db")
        }));
        assert!(fs::read_dir(&backups_b)?.flatten().any(|e| {
            let n = e.file_name().to_string_lossy().to_string();
            n.starts_with("vault-before-import-")
        }));

        let _ = fs::remove_dir_all(&root_a);
        let _ = fs::remove_dir_all(&root_b);
        Ok(())
    }

    #[test]
    fn inflate_fixed_and_stored() -> Result<()> {
        // Raw deflate of b"hello world" (fixed Huffman).
        let deflated: &[u8] = &[0xcb, 0x48, 0xcd, 0xc9, 0xc9, 0x57, 0x28, 0xcf, 0x2f, 0xca, 0x49, 0x01, 0x00];
        assert_eq!(inflate_limited(deflated, 1024)?, b"hello world");
        // Stored block of b"abc".
        let stored: &[u8] = &[0x01, 0x03, 0x00, 0xfc, 0xff, b'a', b'b', b'c'];
        assert_eq!(inflate_limited(stored, 1024)?, b"abc");
        Ok(())
    }

    #[test]
    fn rejects_path_traversal() {
        assert!(safe_zip_rel("../evil.db").is_err());
        assert!(safe_zip_rel("/abs/path").is_err());
        assert!(safe_zip_rel("a\\b").is_err());
        assert!(safe_zip_rel("C:/db").is_err());
        assert_eq!(safe_zip_rel("vault/02-阅读笔记/a.md").unwrap(), "vault/02-阅读笔记/a.md");
    }

    #[test]
    fn rejects_corrupted_truncated_and_bad_inner_db_zips() -> Result<()> {
        let (root_a, prof_a, db_a) = make_profile("source-a")?;
        let (root_b, prof_b, db_b) = make_profile("target-b")?;
        let backups_a = prof_a.join("data/backups");
        let backups_b = prof_b.join("data/backups");
        let exported = export_portable(&root_a, &prof_a, &db_a, &backups_a, false)?;
        let good_zip = fs::read(exported["path"].as_str().unwrap())?;

        // 1. Non-ZIP bytes
        let non_zip = backups_b.join("not-zip.zip");
        fs::write(&non_zip, b"this is not a zip archive at all")?;
        // 2. Truncated ZIP
        let trunc_zip = backups_b.join("truncated.zip");
        fs::write(&trunc_zip, &good_zip[..good_zip.len() / 2])?;
        // 3. Corrupted CRC / corrupted payload inside a valid ZIP structure
        let bad_crc_zip = backups_b.join("bad-crc.zip");
        let mut flipped = good_zip.clone();
        if let Some(pos) = flipped.windows(16).position(|w| w == b"SQLite format 3\0") {
            flipped[pos + 20] ^= 0xFF;
        }
        fs::write(&bad_crc_zip, &flipped)?;
        // 4. Valid ZIP containing corrupted inner SQLite DB
        let bad_inner_zip = backups_b.join("bad-inner.zip");
        {
            let mut zw = ZipWriter::new(File::create(&bad_inner_zip)?);
            zw.write_bytes("data/ismism.db", b"corrupted sqlite bytes")?;
            zw.write_bytes("vault/evil.md", b"should never be written")?;
            zw.finish()?;
        }

        let mut jobs = Maintenance::open(&prof_b)?;
        for bad in [&non_zip, &trunc_zip, &bad_crc_zip, &bad_inner_zip] {
            let err = import_portable(bad, &prof_b, &db_b, &backups_b, &mut jobs)
                .unwrap_err()
                .to_string();
            assert!(
                err.contains("原书库未受影响"),
                "expected safety guidance for {}: {err}",
                bad.display()
            );
        }

        // Verify target DB and Vault remain completely untouched.
        let conn_b = store::readonly(&db_b)?;
        assert_eq!(store::latest(&conn_b)?["n1"]["title"], "target-b");
        assert!(fs::read_to_string(prof_b.join("vault/02-阅读笔记/笔记.md"))?.contains("target-b"));
        assert!(!prof_b.join("vault/evil.md").exists());

        let _ = fs::remove_dir_all(&root_a);
        let _ = fs::remove_dir_all(&root_b);
        Ok(())
    }

    #[test]
    fn export_strips_translation_cache_plugin_storage_and_secrets() -> Result<()> {
        let (root_a, prof_a, db_a) = make_profile("v3-src")?;
        let (root_b, prof_b, db_b) = make_profile("v3-dst")?;
        store::upgrade(&db_a, &prof_a.join("data/backups"))?;
        {
            let c = Connection::open(&db_a)?;
            assert_eq!(c.query_row("pragma user_version", [], |r| r.get::<_, i64>(0))?, 3);
            c.execute(
                "insert into translation_cache(chapter_id,para_hash,target_lang,provider_id,model,translated,created_at) values('c1','h1','zh-CN','openai-compat','m','译文',1)",
                [],
            )?;
            c.execute(
                "insert into plugin_storage(plugin_id,ns,key,value,updated_at) values('tr','ns','k','v',1)",
                [],
            )?;
        }
        let secret = format!("sk-live-secret-{}-tail", store::key());
        fs::write(prof_a.join("local-secrets.json"), format!(r#"{{"api_key":"{secret}"}}"#))?;
        let backups_a = prof_a.join("data/backups");
        let backups_b = prof_b.join("data/backups");

        let exported = export_portable(&root_a, &prof_a, &db_a, &backups_a, false)?;
        let zip_path = PathBuf::from(exported["path"].as_str().unwrap());
        let raw_zip = fs::read(&zip_path)?;
        assert!(!raw_zip.windows(secret.len()).any(|w| w == secret.as_bytes()));

        let mut za = ZipArchive::open(&zip_path)?;
        assert!(!za.entries.iter().any(|e| e.name.contains("local-secrets")));
        let db_entry = za.entries.iter().find(|e| e.name == "profile/data/ismism.db").cloned().unwrap();
        let extracted = backups_a.join("check-v2.db");
        let mut rem = MAX_BYTES;
        za.extract_to_file(&db_entry, &extracted, &mut rem)?;
        {
            let c = store::readonly(&extracted)?;
            assert_eq!(c.query_row("pragma user_version", [], |r| r.get::<_, i64>(0))?, 2);
            let has_tr: bool = c.query_row("select exists(select 1 from sqlite_master where type='table' and name='translation_cache')", [], |r| r.get(0))?;
            let has_ps: bool = c.query_row("select exists(select 1 from sqlite_master where type='table' and name='plugin_storage')", [], |r| r.get(0))?;
            assert!(!has_tr);
            assert!(!has_ps);
        }

        let mut jobs = Maintenance::open(&prof_b)?;
        import_portable(&zip_path, &prof_b, &db_b, &backups_b, &mut jobs)?;
        let c_b = store::readonly(&db_b)?;
        assert_eq!(c_b.query_row("pragma user_version", [], |r| r.get::<_, i64>(0))?, 3);
        let tr_cnt: i64 = c_b.query_row("select count(*) from translation_cache", [], |r| r.get(0))?;
        assert_eq!(tr_cnt, 0);

        let _ = fs::remove_dir_all(&root_a);
        let _ = fs::remove_dir_all(&root_b);
        Ok(())
    }
}
