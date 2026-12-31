use thiserror::Error;

pub type Result<T> = std::result::Result<T, HelenaError>;

#[derive(Debug, Error)]
pub enum HelenaError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("Invalid identifier '{0}': must be 1-128 chars using ASCII letters, digits, '.', '_', or '-', and cannot start with '.'")]
    InvalidId(String),

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Already exists: {0}")]
    AlreadyExists(String),

    #[error("Conflict: {0}")]
    Conflict(String),

    #[error("Invalid input: {0}")]
    InvalidInput(String),

    #[error("Git error: {0}")]
    Git(String),

    #[error("Import error: {0}")]
    Import(String),

    #[error("ACP error: {0}")]
    Acp(String),
}
