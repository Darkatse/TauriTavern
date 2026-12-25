use async_trait::async_trait;
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64, write::EncoderWriter};
use serde_json::Value;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Cursor, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tt_adapter_storage_core::file_system::write_file_blocking;
use tt_adapter_storage_core::png_metadata::{
    PNG_SIGNATURE, read_preferred_text_chunk, replace_text_chunks, write_text_chunk,
};
pub use tt_adapter_storage_core::png_metadata::{TextChunk, read_text_chunks_from_png};
use tt_domain::errors::DomainError;
use tt_domain::json_document::JsonDocument;
use tt_ports::avatar_images::AvatarImageProcessor;
use tt_ports::external_import::CharacterCardEmbedder;

use crate::blocking::run_blocking;

/// PNG text keys used for character data.
const CHUNK_NAME_V2: &str = "chara";
const CHUNK_NAME_V3: &str = "ccv3";

pub fn read_character_data_from_png(source: impl Read + Seek) -> Result<String, DomainError> {
    let chunk =
        read_preferred_text_chunk(source, &[CHUNK_NAME_V3, CHUNK_NAME_V2])?.ok_or_else(|| {
            DomainError::InvalidData("PNG metadata does not contain character data".into())
        })?;
    decode_base64(chunk.text)
}

pub async fn read_character_data_from_png_file(path: &Path) -> Result<String, DomainError> {
    let path = path.to_path_buf();
    run_blocking(move || read_character_data_from_png(open_png(&path)?)).await
}

pub fn write_character_data_to_png(
    image: impl Read + Seek,
    card_json: &str,
    output: &mut dyn Write,
) -> Result<(), DomainError> {
    replace_text_chunks(image, &[CHUNK_NAME_V2, CHUNK_NAME_V3], output, |output| {
        write_card_chunk(output, CHUNK_NAME_V2, |output| {
            output.write_all(card_json.as_bytes())
        })?;
        match v3_card(card_json) {
            Some(card) => write_card_chunk(output, CHUNK_NAME_V3, |output| {
                Ok(serde_json::to_writer(output, &card)?)
            }),
            None => Ok(()),
        }
    })
}

/// Runs `write_card` twice: a chunk declares its length before its data.
fn write_card_chunk(
    output: &mut dyn Write,
    keyword: &str,
    write_card: impl Fn(&mut dyn Write) -> io::Result<()>,
) -> io::Result<()> {
    let mut card_length = ByteCount(0);
    write_card(&mut card_length)?;
    let length = base64::encoded_len(card_length.0, true)
        .ok_or_else(|| io::Error::other("Character card is too large"))?;
    write_text_chunk(output, keyword, length, |output| {
        let mut encoder = EncoderWriter::new(output, &BASE64);
        write_card(&mut encoder)?;
        encoder.finish()?;
        Ok(())
    })
}

struct ByteCount(usize);

impl Write for ByteCount {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.0 += data.len();
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn v3_card(card_json: &str) -> Option<JsonDocument> {
    let mut card = JsonDocument::parse(card_json.as_bytes()).ok()?;
    card.set("spec", &Value::from("chara_card_v3"));
    card.set("spec_version", &Value::from("3.0"));
    Some(card)
}

fn decode_base64(data: String) -> Result<String, DomainError> {
    let bytes = BASE64
        .decode(data.trim())
        .map_err(|e| DomainError::InvalidData(format!("Failed to decode base64: {}", e)))?;

    String::from_utf8(bytes)
        .map_err(|e| DomainError::InvalidData(format!("Failed to convert from UTF-8: {}", e)))
}

fn open_png(path: &Path) -> Result<File, DomainError> {
    File::open(path)
        .map_err(|error| DomainError::file_io("Open image", path.display().to_string(), error))
}

pub(crate) fn is_png_bytes(image_data: &[u8]) -> bool {
    image_data.starts_with(&PNG_SIGNATURE)
}

pub(crate) enum CardImage {
    File(PathBuf),
    Bytes(Vec<u8>),
}

impl CardImage {
    pub(crate) fn write_card(
        &self,
        card_json: &str,
        output: &mut dyn Write,
    ) -> Result<(), DomainError> {
        match self {
            Self::File(path) => write_character_data_to_png(open_png(path)?, card_json, output),
            Self::Bytes(bytes) => {
                write_character_data_to_png(Cursor::new(bytes), card_json, output)
            }
        }
    }
}

pub(crate) fn png_file_holds_card(path: &Path, card_json: &str) -> Result<bool, DomainError> {
    let mut stored = SameBytes(BufReader::new(open_png(path)?));
    let image = CardImage::File(path.to_path_buf());
    Ok(image.write_card(card_json, &mut stored).is_ok()
        && stored.0.fill_buf().is_ok_and(<[u8]>::is_empty))
}

struct SameBytes<R>(R);

impl<R: BufRead> Write for SameBytes<R> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        let stored = self.0.fill_buf()?;
        let length = data.len().min(stored.len());
        if data[..length] != stored[..length] {
            return Err(io::Error::other("content differs"));
        }
        self.0.consume(length);
        Ok(length)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub struct PngCharacterCardEmbedder {
    avatar_images: Arc<dyn AvatarImageProcessor>,
}

impl PngCharacterCardEmbedder {
    pub fn new(avatar_images: Arc<dyn AvatarImageProcessor>) -> Self {
        Self { avatar_images }
    }
}

#[async_trait]
impl CharacterCardEmbedder for PngCharacterCardEmbedder {
    async fn embed(&self, image: &Path, card_json: String) -> Result<(), DomainError> {
        let image_data = tokio::fs::read(image).await.map_err(|error| {
            DomainError::InternalError(format!("Failed to read card image: {error}"))
        })?;
        let png = CardImage::Bytes(self.avatar_images.process(image_data, None).await?);
        let path = image.to_path_buf();
        run_blocking(move || {
            write_file_blocking(&path, |output| png.write_card(&card_json, output))
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::{
        BASE64, read_character_data_from_png, read_character_data_from_png_file,
        read_text_chunks_from_png, write_character_data_to_png,
    };
    use base64::Engine as _;
    use flate2::{Compression, write::ZlibEncoder};
    use image::{DynamicImage, ImageFormat, RgbaImage};
    use serde_json::Value;
    use std::io::{Cursor, Write};
    use std::path::Path;
    use tokio::fs;
    use tt_adapter_storage_core::png_metadata::{
        CHUNK_TYPE_ITXT, CHUNK_TYPE_TEXT, CHUNK_TYPE_ZTXT, PNG_SIGNATURE, replace_text_chunks,
        write_chunk,
    };
    use tt_domain::errors::DomainError;

    fn build_minimal_png() -> Vec<u8> {
        let image = DynamicImage::ImageRgba8(RgbaImage::new(1, 1));
        let mut output = Vec::new();
        let mut cursor = Cursor::new(&mut output);
        image
            .write_to(&mut cursor, ImageFormat::Png)
            .expect("should build png");
        output
    }

    async fn read_streamed_temp(dir: &Path, png: &[u8]) -> Result<String, DomainError> {
        let path = dir.join("card.png");

        fs::write(&path, png).await.expect("write png");
        read_character_data_from_png_file(&path).await
    }

    fn inject_raw_chunks_before_iend(base_png: &[u8], raw_chunks: &[Vec<u8>]) -> Vec<u8> {
        let mut png = Vec::new();
        replace_text_chunks(Cursor::new(base_png), &[], &mut png, |output| {
            raw_chunks
                .iter()
                .try_for_each(|chunk| output.write_all(chunk))
        })
        .expect("inject chunks");
        png
    }

    fn encode_base64(text: &str) -> String {
        BASE64.encode(text)
    }

    fn raw_chunk(chunk_type: [u8; 4], data: &[u8]) -> Vec<u8> {
        let mut chunk = Vec::new();
        write_chunk(&mut chunk, chunk_type, data).expect("write chunk");
        chunk
    }

    fn build_text_chunk(keyword: &str, text: &str) -> Vec<u8> {
        raw_chunk(CHUNK_TYPE_TEXT, format!("{keyword}\0{text}").as_bytes())
    }

    fn write_card(image: &[u8], card_json: &str) -> Result<Vec<u8>, DomainError> {
        let mut png = Vec::new();
        write_character_data_to_png(Cursor::new(image), card_json, &mut png)?;
        Ok(png)
    }

    fn read_card(png: &[u8]) -> Result<String, DomainError> {
        read_character_data_from_png(Cursor::new(png))
    }

    fn build_ztxt_chunk(keyword: &str, text: &str) -> Vec<u8> {
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder
            .write_all(text.as_bytes())
            .expect("compress zTXt payload");
        let compressed = encoder.finish().expect("finish zTXt compression");

        let mut data = Vec::new();
        data.extend_from_slice(keyword.as_bytes());
        data.push(0);
        data.push(0);
        data.extend_from_slice(&compressed);

        raw_chunk(CHUNK_TYPE_ZTXT, &data)
    }

    fn build_itxt_chunk(keyword: &str, text: &str) -> Vec<u8> {
        let mut data = Vec::new();
        data.extend_from_slice(keyword.as_bytes());
        data.push(0);
        data.push(0);
        data.push(0);
        data.push(0);
        data.push(0);
        data.extend_from_slice(text.as_bytes());

        raw_chunk(CHUNK_TYPE_ITXT, &data)
    }

    #[tokio::test]
    async fn streaming_read_supports_compressed_text_metadata() {
        let base_png = build_minimal_png();
        let json = r#"{"spec":"chara_card_v3","spec_version":"3.0","name":"Streamed"}"#;
        let encoded = encode_base64(json);
        let temp = tempfile::tempdir().expect("create temp dir");

        for chunk in [
            build_ztxt_chunk("ccv3", &encoded),
            build_itxt_chunk("ccv3", &encoded),
        ] {
            let png = inject_raw_chunks_before_iend(&base_png, &[chunk]);
            let streamed = read_streamed_temp(temp.path(), &png)
                .await
                .expect("stream metadata");
            assert_eq!(streamed, json);
        }
    }

    #[tokio::test]
    async fn valid_v3_does_not_decode_later_broken_v2_metadata() {
        let json = r#"{"spec":"chara_card_v3","spec_version":"3.0","name":"Keep"}"#;
        let preferred = build_text_chunk("ccv3", &encode_base64(json));
        let broken = raw_chunk(CHUNK_TYPE_ZTXT, b"chara\0\0broken");
        let png = inject_raw_chunks_before_iend(&build_minimal_png(), &[preferred, broken]);
        let temp = tempfile::tempdir().expect("create temp dir");
        assert_eq!(read_streamed_temp(temp.path(), &png).await.unwrap(), json);
    }

    #[tokio::test]
    async fn streaming_read_rejects_truncated_chunks() {
        let mut png = PNG_SIGNATURE.to_vec();
        png.extend_from_slice(&10u32.to_be_bytes());
        png.extend_from_slice(b"IDAT");
        png.extend_from_slice(&[1, 2]);

        let temp = tempfile::tempdir().expect("create temp dir");
        let error = read_streamed_temp(temp.path(), &png)
            .await
            .expect_err("truncated chunk should fail");
        assert!(error.to_string().contains("truncated PNG chunk"), "{error}");
    }

    #[test]
    fn write_replaces_existing_character_metadata_chunks() {
        let base_png = build_minimal_png();
        let first_json =
            r#"{"spec":"chara_card_v2","spec_version":"2.0","name":"Seraphina","chat":"old-chat"}"#;
        let second_json =
            r#"{"spec":"chara_card_v2","spec_version":"2.0","name":"Seraphina","chat":"new-chat"}"#;

        let first_write = write_card(&base_png, first_json).expect("first write succeeds");
        let second_write = write_card(&first_write, second_json).expect("second write succeeds");

        let text_chunks = read_text_chunks_from_png(&second_write).expect("read text metadata");
        let character_chunks_count = text_chunks
            .iter()
            .filter(|chunk| {
                chunk.keyword.eq_ignore_ascii_case("chara")
                    || chunk.keyword.eq_ignore_ascii_case("ccv3")
            })
            .count();

        // Exactly two metadata chunks should remain: one `chara`, one `ccv3`.
        assert_eq!(character_chunks_count, 2);

        let decoded = read_card(&second_write).expect("read should succeed");
        let parsed: Value = serde_json::from_str(&decoded).expect("valid json");
        assert_eq!(parsed.get("chat").and_then(Value::as_str), Some("new-chat"));
    }

    #[test]
    fn write_removes_existing_character_metadata_from_all_text_chunk_types() {
        let base_png = build_minimal_png();
        let old_json =
            r#"{"spec":"chara_card_v3","spec_version":"3.0","name":"Seraphina","chat":"old-chat"}"#;
        let new_json =
            r#"{"spec":"chara_card_v3","spec_version":"3.0","name":"Seraphina","chat":"new-chat"}"#;
        let old_payload = encode_base64(old_json);

        let png_with_old_metadata = inject_raw_chunks_before_iend(
            &base_png,
            &[
                build_ztxt_chunk("chara", &old_payload),
                build_itxt_chunk("ccv3", &old_payload),
            ],
        );
        let old_decoded = read_card(&png_with_old_metadata).expect("read old metadata");
        let old_parsed: Value = serde_json::from_str(&old_decoded).expect("valid old json");
        assert_eq!(
            old_parsed.get("chat").and_then(Value::as_str),
            Some("old-chat")
        );

        let rewritten = write_card(&png_with_old_metadata, new_json).expect("rewrite metadata");
        let decoded = read_card(&rewritten).expect("read new metadata");
        let parsed: Value = serde_json::from_str(&decoded).expect("valid new json");
        assert_eq!(parsed.get("chat").and_then(Value::as_str), Some("new-chat"));

        let text_chunks = read_text_chunks_from_png(&rewritten).expect("read text metadata");
        let character_chunks_count = text_chunks
            .iter()
            .filter(|chunk| {
                chunk.keyword.eq_ignore_ascii_case("chara")
                    || chunk.keyword.eq_ignore_ascii_case("ccv3")
            })
            .count();
        assert_eq!(character_chunks_count, 2);
    }

    #[test]
    fn read_prefers_first_duplicate_metadata_chunk() {
        let base_png = build_minimal_png();
        let old_json =
            r#"{"spec":"chara_card_v2","spec_version":"2.0","name":"Seraphina","chat":"old-chat"}"#;
        let new_json =
            r#"{"spec":"chara_card_v2","spec_version":"2.0","name":"Seraphina","chat":"new-chat"}"#;

        let old_payload = encode_base64(old_json);
        let new_payload = encode_base64(new_json);

        let first_chunk = build_text_chunk("chara", &old_payload);
        let second_chunk = build_text_chunk("chara", &new_payload);

        let png_with_duplicates =
            inject_raw_chunks_before_iend(&base_png, &[first_chunk, second_chunk]);

        let decoded = read_card(&png_with_duplicates).expect("read should succeed");
        let parsed: Value = serde_json::from_str(&decoded).expect("valid json");

        assert_eq!(parsed.get("chat").and_then(Value::as_str), Some("old-chat"));
    }

    #[test]
    fn read_supports_itxt_metadata() {
        let base_png = build_minimal_png();
        let json = r#"{"spec":"chara_card_v2","spec_version":"2.0","name":"Seraphina"}"#;
        let encoded = encode_base64(json);

        let png_with_itxt =
            inject_raw_chunks_before_iend(&base_png, &[build_itxt_chunk("ccv3", &encoded)]);

        let parsed = read_card(&png_with_itxt).expect("read should succeed");
        let parsed_json: Value = serde_json::from_str(&parsed).expect("valid json");

        assert_eq!(
            parsed_json.get("name").and_then(Value::as_str),
            Some("Seraphina")
        );
    }
}
