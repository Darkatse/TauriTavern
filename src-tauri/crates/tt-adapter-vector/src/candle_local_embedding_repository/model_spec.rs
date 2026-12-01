use candle_core::DType;
use tt_adapter_http::PinnedFile;
use tt_ports::repositories::vector_repository::LocalEmbeddingModel;

#[derive(Clone, Copy)]
pub(super) enum Architecture {
    Qwen3,
    Gemma3,
    ModernBert,
}

#[derive(Clone, Copy)]
pub(super) enum Pooling {
    LastToken,
    Mean,
}

#[derive(Clone, Copy)]
pub(super) struct ModelFiles {
    pub config: PinnedFile,
    pub tokenizer: PinnedFile,
    pub weights: PinnedFile,
}

impl ModelFiles {
    pub const fn all(self) -> [PinnedFile; 3] {
        [self.config, self.tokenizer, self.weights]
    }
}

/// Changes that alter embeddings require a new index profile.
#[derive(Clone, Copy)]
pub(super) struct ModelSpec {
    pub files: ModelFiles,
    pub architecture: Architecture,
    pub dtype: DType,
    pub pooling: Pooling,
    pub query_prefix: &'static str,
}

macro_rules! hub_files {
    (
        repo: $repo:literal,
        huggingface: $huggingface:literal,
        modelscope: $modelscope:literal,
        config: ($config_sha256:literal, $config_size:literal $(,)?),
        tokenizer: ($tokenizer_sha256:literal, $tokenizer_size:literal $(,)?),
        weights: ($weights_sha256:literal, $weights_size:literal $(,)?) $(,)?
    ) => {
        ModelFiles {
            config: hub_files!(
                @file $repo, $huggingface, $modelscope, "config.json", $config_sha256, $config_size
            ),
            tokenizer: hub_files!(
                @file $repo, $huggingface, $modelscope, "tokenizer.json", $tokenizer_sha256,
                $tokenizer_size
            ),
            weights: hub_files!(
                @file $repo, $huggingface, $modelscope, "model.safetensors", $weights_sha256,
                $weights_size
            ),
        }
    };
    (
        @file $repo:literal, $huggingface:literal, $modelscope:literal, $name:literal,
        $sha256:literal, $size:literal
    ) => {
        PinnedFile {
            sha256: $sha256,
            size: $size,
            urls: &[
                concat!("https://huggingface.co/", $repo, "/resolve/", $huggingface, "/", $name),
                concat!(
                    "https://modelscope.cn/models/", $repo, "/resolve/", $modelscope, "/", $name
                ),
            ],
        }
    };
}

/// The model cards differ in one space: Qwen writes `Query:{query}`, Harrier `Query: {query}`.
macro_rules! instructed_query {
    ($separator:literal) => {
        concat!(
            "Instruct: Given a conversation context, retrieve relevant passages and memories",
            "\nQuery:",
            $separator
        )
    };
}

impl ModelSpec {
    pub const fn of(model: LocalEmbeddingModel) -> Self {
        match model {
            LocalEmbeddingModel::Qwen3Embedding06B => Self {
                files: hub_files! {
                    repo: "Qwen/Qwen3-Embedding-0.6B",
                    huggingface: "97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3",
                    modelscope: "dd3e37eb506b3addbd930037796e25d349ae9010",
                    config: (
                        "b5bf1f51fc45be473a54718cef92448d90a1be001bf9b9a44b8c7f10a19feaa9",
                        727,
                    ),
                    tokenizer: (
                        "def76fb086971c7867b829c23a26261e38d9d74e02139253b38aeb9df8b4b50a",
                        11_423_705,
                    ),
                    weights: (
                        "0437e45c94563b09e13cb7a64478fc406947a93cb34a7e05870fc8dcd48e23fd",
                        1_191_586_416,
                    ),
                },
                architecture: Architecture::Qwen3,
                dtype: DType::F16,
                pooling: Pooling::LastToken,
                query_prefix: instructed_query!(""),
            },
            LocalEmbeddingModel::HarrierOss270M => Self {
                files: hub_files! {
                    repo: "microsoft/harrier-oss-v1-270m",
                    huggingface: "31de22b673913c7d658c0f03f792d77c2dcf8ebd",
                    modelscope: "759d82bcccc39107ae1a466c81dc44d8f704f166",
                    config: (
                        "f77ed9972d4c5d69e58c4e1ee831d8e38bdbacfa358dfe0ce9a9d1885528976c",
                        1_326,
                    ),
                    tokenizer: (
                        "6852f8d561078cc0cebe70ca03c5bfdd0d60a45f9d2e0e1e4cc05b68e9ec329e",
                        33_385_008,
                    ),
                    weights: (
                        "90933b6826b61afd9331e0ebe3c0598b421a32eda5fb301a114fe36f306cb51a",
                        536_221_640,
                    ),
                },
                architecture: Architecture::Gemma3,
                // Gemma activations overflow F16.
                dtype: DType::BF16,
                pooling: Pooling::LastToken,
                query_prefix: instructed_query!(" "),
            },
            LocalEmbeddingModel::BekkoA8M => Self {
                files: hub_files! {
                    repo: "hotchpotch/bekko-embedding-v1-a8m",
                    huggingface: "c721113d59a1d91b447450324f51c4b3332c924a",
                    modelscope: "c531566b9e2e36e9cf052415956367f9b7766f6a",
                    config: (
                        "950f344b034bb96a6ac3da045b1cd5ba037c08d8e4978471d407324622f8878e",
                        1_207,
                    ),
                    tokenizer: (
                        "8bd47075711f75a143d1b78e01a41cc65c1c591b00d3cfeffc23db07adce1392",
                        34_363_442,
                    ),
                    weights: (
                        "5db74812b69eb6c17845f5ecaab533e6e0816877fcf9639a25dd187862d0e885",
                        211_952_896,
                    ),
                },
                architecture: Architecture::ModernBert,
                dtype: DType::F32,
                pooling: Pooling::Mean,
                query_prefix: "",
            },
        }
    }
}
