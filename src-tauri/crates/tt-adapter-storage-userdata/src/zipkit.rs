use std::borrow::Cow;
use std::fs::{self, File};
use std::io::{self, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};

use zip::read::ZipFile;
use zip::write::SimpleFileOptions as FileOptions;
use zip::{CompressionMethod, ZipArchive};

use tt_adapter_storage_core::file_system::{replace_file_blocking, unique_temp_path};
use tt_domain::errors::DomainError;

/// Applies to the whole archive; a single blank image can exceed it.
const MAX_EXPANSION_RATIO: u64 = 100;
const DEFLATE_TEXT_COMPRESSION_LEVEL: i64 = 1;
const DEFLATE_TEXT_EXTENSIONS: &[&str] = &[
    "json", "jsonl", "txt", "md", "csv", "html", "css", "js", "yaml", "yml", "log", "sse",
];

pub(crate) fn export_file_options(path: impl AsRef<Path>) -> FileOptions {
    let path = path.as_ref();
    let ext = path.extension().and_then(|ext| ext.to_str());
    if let Some(ext) = ext
        && DEFLATE_TEXT_EXTENSIONS
            .iter()
            .any(|candidate| ext.eq_ignore_ascii_case(candidate))
    {
        return FileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .compression_level(Some(DEFLATE_TEXT_COMPRESSION_LEVEL))
            .unix_permissions(0o644);
    }

    FileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .unix_permissions(0o644)
}

pub(crate) fn enclosed_zip_entry_path_with_name<'a, R: Read + ?Sized>(
    entry: &'a ZipFile<'_, R>,
) -> Result<(PathBuf, Cow<'a, str>), DomainError> {
    let name = entry.name().map_err(|error| {
        DomainError::InvalidData(format!("Invalid archive entry name: {error}"))
    })?;
    let path = entry
        .enclosed_name()
        .ok_or_else(|| DomainError::InvalidData(format!("Invalid archive entry path: {name}")))?;
    Ok((path, name))
}

pub(crate) struct MediaArchive {
    zip: ZipArchive<File>,
    remaining_bytes: u64,
}

impl MediaArchive {
    pub(crate) fn open(path: &Path) -> Result<Self, DomainError> {
        let open_error =
            |error| DomainError::file_io("Open archive", path.display().to_string(), error);
        let file = File::open(path).map_err(open_error)?;
        let archive_bytes = file.metadata().map_err(open_error)?.len();
        Ok(Self {
            zip: ZipArchive::new(file).map_err(invalid_archive)?,
            remaining_bytes: archive_bytes.saturating_mul(MAX_EXPANSION_RATIO),
        })
    }

    pub(crate) fn len(&self) -> usize {
        self.zip.len()
    }

    pub(crate) fn entry(&mut self, index: usize) -> Result<ZipFile<'_, File>, DomainError> {
        self.zip.by_index(index).map_err(invalid_archive)
    }

    pub(crate) fn index_of(&self, name: &str) -> Option<usize> {
        self.zip.index_for_name(name)
    }

    pub(crate) fn read(&mut self, index: usize) -> Result<Vec<u8>, DomainError> {
        self.reserve(index)?;
        let mut bytes = Vec::new();
        self.copy_entry(index, &mut bytes)?;
        Ok(bytes)
    }

    /// Replaces no target until every entry has been extracted.
    pub(crate) fn extract(&mut self, files: &[(usize, PathBuf)]) -> Result<(), DomainError> {
        for (index, _) in files {
            self.reserve(*index)?;
        }

        let mut staged = StagedFiles(Vec::with_capacity(files.len()));
        for (index, target) in files {
            let write_error =
                |error| DomainError::file_io("Extract", target.display().to_string(), error);
            if let Some(directory) = target.parent() {
                fs::create_dir_all(directory).map_err(write_error)?;
            }
            let temp = unique_temp_path(target);
            let mut output = File::create_new(&temp).map_err(write_error)?;
            staged.0.push(temp);
            self.copy_entry(*index, &mut output)?;
        }
        for (temp, (_, target)) in staged.0.iter().zip(files) {
            replace_file_blocking(temp, target)?;
        }
        Ok(())
    }

    fn reserve(&mut self, index: usize) -> Result<(), DomainError> {
        let size = self.entry(index)?.size();
        self.remaining_bytes = self.remaining_bytes.checked_sub(size).ok_or_else(|| {
            DomainError::InvalidData(format!(
                "Archive expands to more than {MAX_EXPANSION_RATIO} times its size"
            ))
        })?;
        Ok(())
    }

    /// An entry can hold more than the size it declares.
    fn copy_entry(&mut self, index: usize, output: &mut impl Write) -> Result<(), DomainError> {
        let entry = self.entry(index)?;
        let size = entry.size();
        match io::copy(&mut entry.take(size + 1), output) {
            Ok(written) if written == size => Ok(()),
            Ok(_) => Err(DomainError::InvalidData(
                "Archive is damaged: an entry has the wrong size".to_string(),
            )),
            Err(error)
                if matches!(
                    error.kind(),
                    ErrorKind::InvalidData | ErrorKind::InvalidInput | ErrorKind::UnexpectedEof
                ) =>
            {
                Err(DomainError::InvalidData(format!(
                    "Archive is damaged: {error}"
                )))
            }
            Err(error) => Err(DomainError::InternalError(format!(
                "Failed to extract archive: {error}"
            ))),
        }
    }
}

struct StagedFiles(Vec<PathBuf>);

impl Drop for StagedFiles {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = fs::remove_file(path);
        }
    }
}

pub(crate) async fn run_blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, DomainError> + Send + 'static,
) -> Result<T, DomainError> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|error| DomainError::InternalError(format!("Archive task failed: {error}")))?
}

fn invalid_archive(error: zip::result::ZipError) -> DomainError {
    DomainError::InvalidData(format!("Failed to read archive: {error}"))
}
