use crc32fast::Hasher;
use flate2::read::ZlibDecoder;
use std::io::{self, Read, Seek, SeekFrom, Write};
use tt_domain::errors::DomainError;

pub const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
pub const CHUNK_TYPE_TEXT: [u8; 4] = *b"tEXt";
pub const CHUNK_TYPE_ZTXT: [u8; 4] = *b"zTXt";
pub const CHUNK_TYPE_ITXT: [u8; 4] = *b"iTXt";
pub const CHUNK_TYPE_IEND: [u8; 4] = *b"IEND";

/// Logical text entry parsed from PNG metadata (tEXt/zTXt/iTXt).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextChunk {
    pub keyword: String,
    pub text: String,
}

struct Chunk {
    chunk_type: [u8; 4],
    start: u64,
    data_length: u64,
}

impl Chunk {
    fn is_text(&self) -> bool {
        matches!(
            self.chunk_type,
            CHUNK_TYPE_TEXT | CHUNK_TYPE_ITXT | CHUNK_TYPE_ZTXT
        )
    }
}

struct ChunkReader<R> {
    source: R,
    length: u64,
    next: u64,
}

impl<R: Read + Seek> ChunkReader<R> {
    fn open(mut source: R) -> Result<Self, DomainError> {
        let length = source.seek(SeekFrom::End(0)).map_err(io_error)?;
        source.rewind().map_err(io_error)?;
        let mut signature = Vec::with_capacity(PNG_SIGNATURE.len());
        source
            .by_ref()
            .take(PNG_SIGNATURE.len() as u64)
            .read_to_end(&mut signature)
            .map_err(io_error)?;
        ensure_png_signature(&signature)?;
        Ok(Self {
            source,
            length,
            next: PNG_SIGNATURE.len() as u64,
        })
    }

    fn next_chunk(&mut self) -> Result<Option<Chunk>, DomainError> {
        if self.next + 8 > self.length {
            return Ok(None);
        }
        let mut header = [0; 8];
        self.source
            .seek(SeekFrom::Start(self.next))
            .and_then(|_| self.source.read_exact(&mut header))
            .map_err(io_error)?;
        let chunk = Chunk {
            chunk_type: header[4..].try_into().unwrap(),
            start: self.next,
            data_length: u32::from_be_bytes(header[..4].try_into().unwrap()).into(),
        };
        self.next = chunk.start + 12 + chunk.data_length;
        if self.next > self.length {
            return Err(DomainError::InvalidData("truncated PNG chunk".into()));
        }
        Ok(Some(chunk))
    }

    fn keyword_index(
        &mut self,
        chunk: &Chunk,
        keywords: &[&str],
    ) -> Result<Option<usize>, DomainError> {
        if !chunk.is_text() {
            return Ok(None);
        }
        // PNG limits a keyword to 79 bytes, and a zero byte ends it.
        let start = self.read(chunk.start + 8, chunk.data_length.min(80))?;
        let keyword = start.split(|&byte| byte == 0).next().unwrap_or_default();
        Ok(keywords
            .iter()
            .position(|key| keyword.eq_ignore_ascii_case(key.as_bytes())))
    }

    fn read_data(&mut self, chunk: &Chunk) -> Result<Vec<u8>, DomainError> {
        self.read(chunk.start + 8, chunk.data_length)
    }

    fn read(&mut self, start: u64, length: u64) -> Result<Vec<u8>, DomainError> {
        let mut data = vec![0; length as usize];
        self.source
            .seek(SeekFrom::Start(start))
            .and_then(|_| self.source.read_exact(&mut data))
            .map_err(io_error)?;
        Ok(data)
    }

    fn copy(&mut self, chunk: &Chunk, output: &mut dyn Write) -> Result<(), DomainError> {
        self.source
            .seek(SeekFrom::Start(chunk.start))
            .and_then(|_| {
                let mut raw = self.source.by_ref().take(chunk.data_length + 12);
                io::copy(&mut raw, output)
            })
            .map_err(io_error)?;
        Ok(())
    }
}

pub fn ensure_png_signature(image_data: &[u8]) -> Result<(), DomainError> {
    if image_data.len() < PNG_SIGNATURE.len() || image_data[..PNG_SIGNATURE.len()] != PNG_SIGNATURE
    {
        return Err(DomainError::InvalidData(
            "Failed to read PNG header: invalid PNG signature".to_string(),
        ));
    }

    Ok(())
}

fn decode_latin1(bytes: Vec<u8>) -> String {
    if bytes.is_ascii() {
        return String::from_utf8(bytes).expect("ASCII is UTF-8");
    }
    bytes.into_iter().map(char::from).collect()
}

fn split_keyword<'a>(
    data: &'a [u8],
    chunk_name: &str,
) -> Result<(&'a [u8], &'a [u8]), DomainError> {
    let Some(nul) = data.iter().position(|&byte| byte == 0) else {
        return Err(DomainError::InvalidData(format!(
            "Failed to parse PNG metadata: invalid {} chunk",
            chunk_name
        )));
    };

    Ok((&data[..nul], &data[nul + 1..]))
}

fn parse_text_chunk(chunk_type: [u8; 4], mut data: Vec<u8>) -> Result<TextChunk, DomainError> {
    if chunk_type == CHUNK_TYPE_TEXT {
        let keyword = split_keyword(&data, "tEXt")?.0.to_vec();
        data.drain(..=keyword.len());
        return Ok(TextChunk {
            keyword: decode_latin1(keyword),
            text: decode_latin1(data),
        });
    }

    if chunk_type == CHUNK_TYPE_ZTXT {
        let (keyword, rest) = split_keyword(&data, "zTXt")?;
        let Some((&compression_method, compressed_text)) = rest.split_first() else {
            return Err(DomainError::InvalidData(
                "Failed to decode zTXt metadata: missing compression method".to_string(),
            ));
        };

        if compression_method != 0 {
            return Err(DomainError::InvalidData(
                "Failed to decode zTXt metadata: unsupported compression method".to_string(),
            ));
        }

        let mut decoder = ZlibDecoder::new(compressed_text);
        let mut decoded = Vec::new();
        decoder.read_to_end(&mut decoded).map_err(|error| {
            DomainError::InvalidData(format!("Failed to decode zTXt metadata: {}", error))
        })?;

        return Ok(TextChunk {
            keyword: decode_latin1(keyword.to_vec()),
            text: decode_latin1(decoded),
        });
    }

    let (keyword, rest) = split_keyword(&data, "iTXt")?;
    if rest.len() < 2 {
        return Err(DomainError::InvalidData(
            "Failed to decode iTXt metadata: missing compression fields".to_string(),
        ));
    }

    let compression_flag = rest[0];
    let compression_method = rest[1];
    let mut cursor = &rest[2..];

    let (_, after_language) = split_keyword(cursor, "iTXt")?;
    cursor = after_language;
    let (_, after_translated) = split_keyword(cursor, "iTXt")?;
    cursor = after_translated;

    let text_bytes = if compression_flag == 0 {
        cursor.to_vec()
    } else if compression_flag == 1 {
        if compression_method != 0 {
            return Err(DomainError::InvalidData(
                "Failed to decode iTXt metadata: unsupported compression method".to_string(),
            ));
        }

        let mut decoder = ZlibDecoder::new(cursor);
        let mut decoded = Vec::new();
        decoder.read_to_end(&mut decoded).map_err(|error| {
            DomainError::InvalidData(format!("Failed to decode iTXt metadata: {}", error))
        })?;
        decoded
    } else {
        return Err(DomainError::InvalidData(
            "Failed to decode iTXt metadata: invalid compression flag".to_string(),
        ));
    };

    let text = String::from_utf8(text_bytes).map_err(|error| {
        DomainError::InvalidData(format!("Failed to decode iTXt metadata: {}", error))
    })?;

    Ok(TextChunk {
        keyword: decode_latin1(keyword.to_vec()),
        text,
    })
}

struct ChunkWriter<'a> {
    output: &'a mut dyn Write,
    checksum: Hasher,
    remaining: usize,
}

impl Write for ChunkWriter<'_> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.len() > self.remaining {
            return Err(io::Error::other(
                "PNG chunk data exceeds its declared length",
            ));
        }
        let written = self.output.write(data)?;
        self.checksum.update(&data[..written]);
        self.remaining -= written;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.output.flush()
    }
}

fn write_chunk_with(
    output: &mut dyn Write,
    chunk_type: [u8; 4],
    length: usize,
    write_data: impl FnOnce(&mut dyn Write) -> io::Result<()>,
) -> io::Result<()> {
    let declared = u32::try_from(length).map_err(io::Error::other)?;
    output.write_all(&declared.to_be_bytes())?;
    output.write_all(&chunk_type)?;
    let mut checksum = Hasher::new();
    checksum.update(&chunk_type);
    let mut data = ChunkWriter {
        output,
        checksum,
        remaining: length,
    };
    write_data(&mut data)?;
    if data.remaining > 0 {
        return Err(io::Error::other(
            "PNG chunk data is shorter than its declared length",
        ));
    }
    let checksum = data.checksum.finalize();
    output.write_all(&checksum.to_be_bytes())
}

pub fn write_chunk(output: &mut dyn Write, chunk_type: [u8; 4], data: &[u8]) -> io::Result<()> {
    write_chunk_with(output, chunk_type, data.len(), |output| {
        output.write_all(data)
    })
}

/// `write_text` must write Latin-1, the encoding of tEXt.
pub fn write_text_chunk(
    output: &mut dyn Write,
    keyword: &str,
    length: usize,
    write_text: impl FnOnce(&mut dyn Write) -> io::Result<()>,
) -> io::Result<()> {
    write_chunk_with(
        output,
        CHUNK_TYPE_TEXT,
        keyword.len() + 1 + length,
        |output| {
            output.write_all(keyword.as_bytes())?;
            output.write_all(&[0])?;
            write_text(output)
        },
    )
}

pub fn write_utf8_text_chunk(output: &mut dyn Write, keyword: &str, text: &str) -> io::Result<()> {
    let mut data = Vec::with_capacity(keyword.len() + text.len() + 5);
    data.extend_from_slice(keyword.as_bytes());
    data.extend_from_slice(&[0; 5]); // Uncompressed iTXt, no language or translated keyword.
    data.extend_from_slice(text.as_bytes());
    write_chunk(output, CHUNK_TYPE_ITXT, &data)
}

pub fn read_text_chunks_from_png(image: &[u8]) -> Result<Vec<TextChunk>, DomainError> {
    let mut chunks = ChunkReader::open(io::Cursor::new(image))?;
    let mut fields = Vec::new();
    while let Some(chunk) = chunks.next_chunk()? {
        if chunk.chunk_type == CHUNK_TYPE_IEND {
            break;
        }
        if chunk.is_text() {
            let data = chunks.read_data(&chunk)?;
            fields.push(parse_text_chunk(chunk.chunk_type, data)?);
        }
    }
    Ok(fields)
}

/// Earlier keywords take precedence. Damaged metadata in any other field is not an error.
pub fn read_preferred_text_chunk(
    source: impl Read + Seek,
    keywords: &[&str],
) -> Result<Option<TextChunk>, DomainError> {
    let mut chunks = ChunkReader::open(source)?;
    let mut selected: Option<(usize, Chunk)> = None;
    while let Some(chunk) = chunks.next_chunk()? {
        if chunk.chunk_type == CHUNK_TYPE_IEND {
            break;
        }
        if let Some(index) = chunks.keyword_index(&chunk, keywords)?
            && selected.as_ref().is_none_or(|(best, _)| index < *best)
        {
            selected = Some((index, chunk));
            if index == 0 {
                break;
            }
        }
    }
    let Some((_, chunk)) = selected else {
        return Ok(None);
    };
    let data = chunks.read_data(&chunk)?;
    parse_text_chunk(chunk.chunk_type, data).map(Some)
}

pub fn replace_text_chunks(
    image: impl Read + Seek,
    keywords: &[&str],
    output: &mut dyn Write,
    write_replacement: impl FnOnce(&mut dyn Write) -> io::Result<()>,
) -> Result<(), DomainError> {
    let mut chunks = ChunkReader::open(image)?;
    output.write_all(&PNG_SIGNATURE).map_err(io_error)?;
    while let Some(chunk) = chunks.next_chunk()? {
        if chunk.chunk_type == CHUNK_TYPE_IEND {
            write_replacement(output).map_err(io_error)?;
            return chunks.copy(&chunk, output);
        }
        if chunks.keyword_index(&chunk, keywords)?.is_none() {
            chunks.copy(&chunk, output)?;
        }
    }
    Err(DomainError::InvalidData("PNG is missing IEND".into()))
}

fn io_error(error: io::Error) -> DomainError {
    DomainError::InternalError(error.to_string())
}
