use crate::error::{HelenaError, Result};
use crate::model::{
    InstructionDoc, InstructionLayer, LibraryConfig, LibrarySnapshot, McpPackage, ProjectProfile,
    RepoCatalogEntry, SkillDetail, SkillSummary,
};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use walkdir::WalkDir;

const LIBRARY_FILE: &str = "library.json";
const PROJECT_FILE: &str = "project.json";

static ATOMIC_WRITE_SEQ: AtomicU64 = AtomicU64::new(0);

/// Atomically write bytes to `path` via a sibling temporary file + fsync + rename,
/// preventing truncated JSON/Markdown files on sudden process crash or power loss.
pub(crate) fn atomic_write_bytes(path: &Path, data: &[u8]) -> Result<()> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let seq = ATOMIC_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("helena");
    let tmp_path = parent.join(format!(
        ".{file_name}.helena-tmp-{}-{seq}",
        std::process::id()
    ));

    let write_res = (|| -> std::io::Result<()> {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        f.write_all(data)?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.into());
    }

    if let Err(rename_err) = fs::rename(&tmp_path, path) {
        // On Windows, fs::rename fails when destination already exists.
        #[cfg(windows)]
        {
            if path.exists() {
                let _ = fs::remove_file(path);
                if fs::rename(&tmp_path, path).is_ok() {
                    return Ok(());
                }
            }
        }
        let _ = fs::remove_file(&tmp_path);
        return Err(rename_err.into());
    }

    Ok(())
}

#[derive(Debug, Clone)]
pub struct HelenaStore {
    root: PathBuf,
}

impl HelenaStore {
    pub fn default_library_path() -> PathBuf {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".helena")
    }

    pub fn open_or_init(root: impl AsRef<Path>) -> Result<Self> {
        let root = expand_tilde(root.as_ref());
        let store = Self { root };
        store.ensure_layout()?;
        Ok(store)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn library_config_path(&self) -> PathBuf {
        self.root.join(LIBRARY_FILE)
    }

    pub fn skills_dir(&self) -> PathBuf {
        self.root.join("skills")
    }

    pub fn mcps_dir(&self) -> PathBuf {
        self.root.join("mcps")
    }

    pub fn global_instructions_dir(&self) -> PathBuf {
        self.root.join("instructions").join("global")
    }

    pub fn repo_instructions_dir(&self) -> PathBuf {
        self.root.join("instructions").join("repos")
    }

    pub fn projects_dir(&self) -> PathBuf {
        self.root.join("projects")
    }

    pub fn project_dir(&self, project_id: &str) -> Result<PathBuf> {
        validate_id(project_id)?;
        Ok(self.projects_dir().join(project_id))
    }

    pub fn project_instructions_dir(&self, project_id: &str) -> Result<PathBuf> {
        Ok(self.project_dir(project_id)?.join("instructions"))
    }

    fn ensure_layout(&self) -> Result<()> {
        fs::create_dir_all(self.skills_dir())?;
        fs::create_dir_all(self.mcps_dir())?;
        fs::create_dir_all(self.global_instructions_dir())?;
        fs::create_dir_all(self.repo_instructions_dir())?;
        fs::create_dir_all(self.projects_dir())?;

        let config_path = self.library_config_path();
        if !config_path.exists() {
            self.save_config(&LibraryConfig::default())?;
        }
        Ok(())
    }

    pub fn load_config(&self) -> Result<LibraryConfig> {
        let path = self.library_config_path();
        if !path.exists() {
            return Ok(LibraryConfig::default());
        }
        let raw = fs::read_to_string(path)?;
        let config: LibraryConfig = serde_json::from_str(&raw)?;
        Ok(config)
    }

    pub fn save_config(&self, config: &LibraryConfig) -> Result<()> {
        for (repo_id, entry) in &config.repos {
            validate_id(repo_id)?;
            if entry.id != *repo_id {
                validate_id(&entry.id)?;
            }
        }
        let json = serde_json::to_string_pretty(config)?;
        atomic_write_bytes(&self.library_config_path(), format!("{json}\n").as_bytes())?;
        Ok(())
    }

    pub fn snapshot(&self) -> Result<LibrarySnapshot> {
        let projects = self.list_projects()?;
        let mut project_instructions = Vec::new();
        for project in &projects {
            if let Ok(docs) = self.list_project_instructions(&project.id) {
                project_instructions.extend(docs);
            }
        }
        project_instructions.sort_by(|a, b| {
            a.project_id
                .cmp(&b.project_id)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(LibrarySnapshot {
            library_path: self.root.to_string_lossy().to_string(),
            config: self.load_config()?,
            skills: self.list_skills()?,
            mcps: self.list_mcps()?,
            global_instructions: self.list_global_instructions()?,
            repo_instructions: self.list_repo_instructions()?,
            project_instructions,
            projects,
        })
    }

    // --- Repo Catalog ---

    pub fn upsert_repo(&self, mut entry: RepoCatalogEntry) -> Result<RepoCatalogEntry> {
        validate_id(&entry.id)?;
        entry.local_path = entry.local_path.trim().to_string();
        entry.remote_url = normalize_catalog_remote_url(entry.remote_url.as_deref())?;
        let mut config = self.load_config()?;
        config.repos.insert(entry.id.clone(), entry.clone());
        self.save_config(&config)?;
        self.ensure_repo_instruction(&entry.id)?;
        Ok(entry)
    }

    pub fn delete_repo(&self, repo_id: &str) -> Result<()> {
        validate_id(repo_id)?;
        let mut config = self.load_config()?;
        if config.repos.remove(repo_id).is_none() {
            return Err(HelenaError::NotFound(format!("repository '{repo_id}'")));
        }
        self.save_config(&config)?;
        Ok(())
    }

    // --- MCP Packages ---

    pub fn mcp_path(&self, mcp_id: &str) -> Result<PathBuf> {
        validate_id(mcp_id)?;
        Ok(self.mcps_dir().join(format!("{mcp_id}.json")))
    }

    pub fn list_mcps(&self) -> Result<Vec<McpPackage>> {
        let mut mcps = Vec::new();
        let dir = self.mcps_dir();
        if !dir.exists() {
            return Ok(mcps);
        }
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            if !path.is_file() || path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if stem.starts_with('.') || validate_id(stem).is_err() {
                continue;
            }
            if let Ok(pkg) = read_mcp_package_file(stem, &path) {
                mcps.push(pkg);
            }
        }
        mcps.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(mcps)
    }

    pub fn get_mcp(&self, mcp_id: &str) -> Result<McpPackage> {
        let path = self.mcp_path(mcp_id)?;
        if !path.is_file() {
            return Err(HelenaError::NotFound(format!("MCP package '{mcp_id}'")));
        }
        read_mcp_package_file(mcp_id, &path)
    }

    pub fn save_mcp(
        &self,
        mcp_id: &str,
        description: &str,
        servers: BTreeMap<String, serde_json::Value>,
    ) -> Result<McpPackage> {
        validate_id(mcp_id)?;
        if servers.is_empty() {
            return Err(HelenaError::InvalidInput(
                "MCP package must define at least one server under mcpServers".into(),
            ));
        }
        for (name, val) in &servers {
            if name.trim().is_empty() {
                return Err(HelenaError::InvalidInput(
                    "MCP server name cannot be empty".into(),
                ));
            }
            if !val.is_object() {
                return Err(HelenaError::InvalidInput(format!(
                    "MCP server '{name}' configuration must be a JSON object"
                )));
            }
        }

        fs::create_dir_all(self.mcps_dir())?;
        let path = self.mcp_path(mcp_id)?;
        let stored = StoredMcpPackageFile {
            description: description.trim().to_string(),
            mcp_servers: servers.clone(),
        };
        let json = serde_json::to_string_pretty(&stored)?;
        atomic_write_bytes(&path, format!("{json}\n").as_bytes())?;
        Ok(McpPackage {
            id: mcp_id.to_string(),
            description: stored.description,
            servers,
            path: path.to_string_lossy().to_string(),
        })
    }

    pub fn delete_mcp(&self, mcp_id: &str) -> Result<()> {
        let path = self.mcp_path(mcp_id)?;
        if !path.is_file() {
            return Err(HelenaError::NotFound(format!("MCP package '{mcp_id}'")));
        }
        fs::remove_file(path)?;
        // Detach deleted package from any projects referencing it.
        if let Ok(projects) = self.list_projects() {
            for mut p in projects {
                if p.mcps.iter().any(|m| m == mcp_id) {
                    p.mcps.retain(|m| m != mcp_id);
                    let _ = self.save_project(p);
                }
            }
        }
        Ok(())
    }

    // --- Skills ---

    pub fn skill_dir(&self, skill_id: &str) -> Result<PathBuf> {
        validate_id(skill_id)?;
        Ok(self.skills_dir().join(skill_id))
    }

    pub fn list_skills(&self) -> Result<Vec<SkillSummary>> {
        let mut skills = Vec::new();
        let dir = self.skills_dir();
        if !dir.exists() {
            return Ok(skills);
        }

        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(id) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if id.starts_with('.') {
                continue;
            }
            let skill_md_path = path.join("SKILL.md");
            if !skill_md_path.is_file() {
                continue;
            }
            skills.push(build_skill_summary(id, &path)?);
        }
        skills.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(skills)
    }

    pub fn get_skill(&self, skill_id: &str) -> Result<SkillDetail> {
        let dir = self.skill_dir(skill_id)?;
        let skill_md_path = dir.join("SKILL.md");
        if !skill_md_path.is_file() {
            return Err(HelenaError::NotFound(format!("skill '{skill_id}'")));
        }
        let summary = build_skill_summary(skill_id, &dir)?;
        let skill_md = fs::read_to_string(&skill_md_path)?;
        let files = collect_relative_files(&dir)?;
        Ok(SkillDetail {
            summary,
            skill_md,
            files,
        })
    }

    pub fn save_skill_md(&self, skill_id: &str, content: &str) -> Result<SkillDetail> {
        let dir = self.skill_dir(skill_id)?;
        fs::create_dir_all(&dir)?;
        atomic_write_bytes(&dir.join("SKILL.md"), content.as_bytes())?;
        self.get_skill(skill_id)
    }

    pub fn delete_skill(&self, skill_id: &str) -> Result<()> {
        let dir = self.skill_dir(skill_id)?;
        if !dir.exists() {
            return Err(HelenaError::NotFound(format!("skill '{skill_id}'")));
        }
        fs::remove_dir_all(dir)?;
        Ok(())
    }

    pub fn read_skill_file(&self, skill_id: &str, relative_path: &str) -> Result<String> {
        let dir = self.skill_dir(skill_id)?;
        if !dir.is_dir() {
            return Err(HelenaError::NotFound(format!("skill '{skill_id}'")));
        }
        if relative_path.is_empty()
            || relative_path.starts_with('/')
            || relative_path.starts_with('\\')
            || relative_path.split(['/', '\\']).any(|seg| seg == "..")
        {
            return Err(HelenaError::InvalidInput(format!(
                "invalid relative skill file path: '{relative_path}'"
            )));
        }
        let target = dir.join(relative_path);
        let canonical_root = fs::canonicalize(&dir)?;
        let canonical_target = fs::canonicalize(&target).map_err(|_| {
            HelenaError::NotFound(format!("file '{relative_path}' in skill '{skill_id}'"))
        })?;
        if !canonical_target.starts_with(&canonical_root) || !canonical_target.is_file() {
            return Err(HelenaError::InvalidInput(format!(
                "path escapes skill package: '{relative_path}'"
            )));
        }
        let meta = fs::metadata(&canonical_target)?;
        const MAX_PREVIEW_BYTES: u64 = 512 * 1024;
        if meta.len() > MAX_PREVIEW_BYTES {
            return Err(HelenaError::InvalidInput(format!(
                "file '{relative_path}' is too large to preview ({} bytes)",
                meta.len()
            )));
        }
        let bytes = fs::read(&canonical_target)?;
        String::from_utf8(bytes).map_err(|_| {
            HelenaError::InvalidInput(format!(
                "file '{relative_path}' appears to be binary and cannot be displayed as text"
            ))
        })
    }

    // --- Global Instructions ---

    pub fn list_global_instructions(&self) -> Result<Vec<InstructionDoc>> {
        list_markdown_docs(&self.global_instructions_dir(), InstructionLayer::Global)
    }

    pub fn get_global_instruction(&self, id: &str) -> Result<InstructionDoc> {
        validate_id(id)?;
        let path = self.global_instructions_dir().join(format!("{id}.md"));
        if !path.is_file() {
            return Err(HelenaError::NotFound(format!("global instruction '{id}'")));
        }
        Ok(InstructionDoc {
            id: id.to_string(),
            layer: InstructionLayer::Global,
            content: fs::read_to_string(&path)?,
            path: path.to_string_lossy().to_string(),
            mapped_repo_id: None,
            project_id: None,
        })
    }

    pub fn save_global_instruction(&self, id: &str, content: &str) -> Result<InstructionDoc> {
        validate_id(id)?;
        let dir = self.global_instructions_dir();
        fs::create_dir_all(&dir)?;
        let path = dir.join(format!("{id}.md"));
        atomic_write_bytes(&path, content.as_bytes())?;
        Ok(InstructionDoc {
            id: id.to_string(),
            layer: InstructionLayer::Global,
            content: content.to_string(),
            path: path.to_string_lossy().to_string(),
            mapped_repo_id: None,
            project_id: None,
        })
    }

    pub fn delete_global_instruction(&self, id: &str) -> Result<()> {
        validate_id(id)?;
        let path = self.global_instructions_dir().join(format!("{id}.md"));
        if !path.is_file() {
            return Err(HelenaError::NotFound(format!("global instruction '{id}'")));
        }
        fs::remove_file(path)?;
        Ok(())
    }

    // --- Repo Instructions ---

    pub fn ensure_repo_instruction(&self, repo_id: &str) -> Result<InstructionDoc> {
        validate_id(repo_id)?;
        let dir = self.repo_instructions_dir();
        fs::create_dir_all(&dir)?;
        let path = dir.join(format!("{repo_id}.md"));
        if !path.exists() {
            atomic_write_bytes(&path, b"")?;
        }
        self.get_repo_instruction(repo_id)
    }

    pub fn list_repo_instructions(&self) -> Result<Vec<InstructionDoc>> {
        let mut docs = list_markdown_docs(&self.repo_instructions_dir(), InstructionLayer::Repo)?;
        for doc in &mut docs {
            doc.mapped_repo_id = Some(doc.id.clone());
        }
        Ok(docs)
    }

    pub fn get_repo_instruction(&self, repo_id: &str) -> Result<InstructionDoc> {
        validate_id(repo_id)?;
        let path = self.repo_instructions_dir().join(format!("{repo_id}.md"));
        if !path.is_file() {
            return Err(HelenaError::NotFound(format!(
                "repo instruction '{repo_id}'"
            )));
        }
        Ok(InstructionDoc {
            id: repo_id.to_string(),
            layer: InstructionLayer::Repo,
            content: fs::read_to_string(&path)?,
            path: path.to_string_lossy().to_string(),
            mapped_repo_id: Some(repo_id.to_string()),
            project_id: None,
        })
    }

    pub fn save_repo_instruction(&self, repo_id: &str, content: &str) -> Result<InstructionDoc> {
        validate_id(repo_id)?;
        let dir = self.repo_instructions_dir();
        fs::create_dir_all(&dir)?;
        let path = dir.join(format!("{repo_id}.md"));
        atomic_write_bytes(&path, content.as_bytes())?;
        Ok(InstructionDoc {
            id: repo_id.to_string(),
            layer: InstructionLayer::Repo,
            content: content.to_string(),
            path: path.to_string_lossy().to_string(),
            mapped_repo_id: Some(repo_id.to_string()),
            project_id: None,
        })
    }

    pub fn delete_repo_instruction(&self, repo_id: &str) -> Result<()> {
        validate_id(repo_id)?;
        let path = self.repo_instructions_dir().join(format!("{repo_id}.md"));
        if !path.is_file() {
            return Err(HelenaError::NotFound(format!(
                "repo instruction '{repo_id}'"
            )));
        }
        fs::remove_file(path)?;
        Ok(())
    }

    // --- Projects ---

    pub fn list_projects(&self) -> Result<Vec<ProjectProfile>> {
        let mut projects = Vec::new();
        let dir = self.projects_dir();
        if !dir.exists() {
            return Ok(projects);
        }
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let json_path = path.join(PROJECT_FILE);
            if !json_path.is_file() {
                continue;
            }
            let raw = fs::read_to_string(json_path)?;
            let profile: ProjectProfile = serde_json::from_str(&raw)?;
            projects.push(profile);
        }
        projects.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(projects)
    }

    pub fn get_project(&self, project_id: &str) -> Result<ProjectProfile> {
        let json_path = self.project_dir(project_id)?.join(PROJECT_FILE);
        if !json_path.is_file() {
            return Err(HelenaError::NotFound(format!("project '{project_id}'")));
        }
        let raw = fs::read_to_string(json_path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn save_project(&self, mut profile: ProjectProfile) -> Result<ProjectProfile> {
        validate_id(&profile.id)?;
        if profile.name.trim().is_empty() {
            profile.name = profile.id.clone();
        }
        if profile.clients.is_empty() {
            return Err(HelenaError::InvalidInput(
                "at least one AI client must be selected".into(),
            ));
        }
        for binding in &profile.repos {
            validate_id(&binding.repo_id)?;
            self.ensure_repo_instruction(&binding.repo_id)?;
        }
        let mut seen_mcps = std::collections::HashSet::new();
        profile
            .mcps
            .retain(|m| validate_id(m).is_ok() && seen_mcps.insert(m.clone()));

        let dir = self.project_dir(&profile.id)?;
        fs::create_dir_all(dir.join("instructions"))?;
        let json = serde_json::to_string_pretty(&profile)?;
        atomic_write_bytes(&dir.join(PROJECT_FILE), format!("{json}\n").as_bytes())?;
        Ok(profile)
    }

    pub fn delete_project(&self, project_id: &str) -> Result<()> {
        let dir = self.project_dir(project_id)?;
        if !dir.exists() {
            return Err(HelenaError::NotFound(format!("project '{project_id}'")));
        }
        fs::remove_dir_all(dir)?;
        Ok(())
    }

    // --- Project Instructions ---

    pub fn list_project_instructions(&self, project_id: &str) -> Result<Vec<InstructionDoc>> {
        let dir = self.project_instructions_dir(project_id)?;
        let mut docs = list_markdown_docs(&dir, InstructionLayer::Project)?;
        for doc in &mut docs {
            doc.project_id = Some(project_id.to_string());
        }
        Ok(docs)
    }

    pub fn save_project_instruction(
        &self,
        project_id: &str,
        instruction_id: &str,
        content: &str,
    ) -> Result<InstructionDoc> {
        validate_id(instruction_id)?;
        let dir = self.project_instructions_dir(project_id)?;
        fs::create_dir_all(&dir)?;
        let path = dir.join(format!("{instruction_id}.md"));
        atomic_write_bytes(&path, content.as_bytes())?;
        Ok(InstructionDoc {
            id: instruction_id.to_string(),
            layer: InstructionLayer::Project,
            content: content.to_string(),
            path: path.to_string_lossy().to_string(),
            mapped_repo_id: None,
            project_id: Some(project_id.to_string()),
        })
    }

    pub fn delete_project_instruction(&self, project_id: &str, instruction_id: &str) -> Result<()> {
        validate_id(instruction_id)?;
        let path = self
            .project_instructions_dir(project_id)?
            .join(format!("{instruction_id}.md"));
        if !path.is_file() {
            return Err(HelenaError::NotFound(format!(
                "project instruction '{project_id}/{instruction_id}'"
            )));
        }
        fs::remove_file(path)?;
        Ok(())
    }

    /// Resolves the ordered 3-layer instruction stack for a project:
    /// 1. Global instructions (selected by project)
    /// 2. Repo instructions (automatically mapped from project's bound repos)
    /// 3. Project instructions (local overrides, highest precedence)
    pub fn resolve_project_instructions(&self, project: &ProjectProfile) -> Result<Vec<InstructionDoc>> {
        let mut docs = Vec::new();

        for global_id in &project.global_instructions {
            if let Ok(doc) = self.get_global_instruction(global_id) {
                docs.push(doc);
            }
        }

        let mut seen_repos = std::collections::BTreeSet::new();
        for binding in &project.repos {
            if seen_repos.insert(binding.repo_id.clone()) {
                if let Ok(doc) = self.get_repo_instruction(&binding.repo_id) {
                    docs.push(doc);
                }
            }
        }

        let project_docs = self.list_project_instructions(&project.id)?;
        docs.extend(project_docs);
        Ok(docs)
    }

    /// Build a complete preview of a project's effective 3-layer instruction stack
    /// (Global -> Repo -> Project) along with exact Copilot target paths and Codex AGENTS.md output.
    pub fn preview_effective_instructions(
        &self,
        project_id: &str,
    ) -> Result<EffectiveInstructionPreview> {
        let project = self.get_project(project_id)?;
        let layers = self.resolve_project_instructions(&project)?;
        let copilot_files = layers
            .iter()
            .filter(|doc| !doc.content.trim().is_empty())
            .map(|doc| {
                let prefix = match doc.layer {
                    InstructionLayer::Global => "global",
                    InstructionLayer::Repo => "repo",
                    InstructionLayer::Project => "project",
                };
                format!(".github/instructions/{prefix}-{}.instructions.md", doc.id)
            })
            .collect();
        let codex_agents_md = crate::sync::render_codex_agents_md(&project, &layers);
        let total_lines = codex_agents_md.lines().count();
        let total_chars = codex_agents_md.chars().count();
        Ok(EffectiveInstructionPreview {
            project_id: project.id,
            layers,
            copilot_files,
            codex_agents_md,
            total_lines,
            total_chars,
        })
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct EffectiveInstructionPreview {
    pub project_id: String,
    pub layers: Vec<InstructionDoc>,
    pub copilot_files: Vec<String>,
    pub codex_agents_md: String,
    pub total_lines: usize,
    pub total_chars: usize,
}

pub fn validate_id(id: &str) -> Result<()> {
    if id.is_empty() || id.len() > 128 || id.starts_with('.') || id.ends_with('.') {
        return Err(HelenaError::InvalidId(id.to_string()));
    }
    if id.contains("..")
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(HelenaError::InvalidId(id.to_string()));
    }
    // Reject Windows reserved device filenames (e.g., CON, PRN, AUX, NUL, COM1..COM9, LPT1..LPT9)
    // including forms with extensions like `CON.md`.
    let base = id.split('.').next().unwrap_or(id);
    if is_windows_reserved_name(base) {
        return Err(HelenaError::InvalidId(id.to_string()));
    }
    Ok(())
}

fn is_windows_reserved_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

pub fn expand_tilde(path: &Path) -> PathBuf {
    let Some(raw) = path.to_str() else {
        return path.to_path_buf();
    };
    if raw == "~" {
        return dirs::home_dir().unwrap_or_else(|| path.to_path_buf());
    }
    if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    path.to_path_buf()
}

pub fn collect_relative_files(dir: &Path) -> Result<Vec<String>> {
    let mut files = Vec::new();
    for entry in WalkDir::new(dir).follow_links(false) {
        let entry = entry.map_err(|e| std::io::Error::other(e.to_string()))?;
        if !entry.file_type().is_file() {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(dir)
            .map_err(|e| std::io::Error::other(e.to_string()))?;
        let rel_str = path_to_posix(rel);
        if rel_str.starts_with(".git/") || rel_str == ".DS_Store" {
            continue;
        }
        files.push(rel_str);
    }
    files.sort();
    Ok(files)
}

pub fn path_to_posix(path: &Path) -> String {
    path.components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join("/")
}

fn list_markdown_docs(dir: &Path, layer: InstructionLayer) -> Result<Vec<InstructionDoc>> {
    let mut docs = Vec::new();
    if !dir.exists() {
        return Ok(docs);
    }
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if path.extension().and_then(|s| s.to_str()) != Some("md") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if stem.starts_with('.') {
            continue;
        }
        docs.push(InstructionDoc {
            id: stem.to_string(),
            layer,
            content: fs::read_to_string(&path)?,
            path: path.to_string_lossy().to_string(),
            mapped_repo_id: None,
            project_id: None,
        });
    }
    docs.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(docs)
}

fn build_skill_summary(id: &str, dir: &Path) -> Result<SkillSummary> {
    let content = fs::read_to_string(dir.join("SKILL.md"))?;
    let (name, description) = parse_skill_frontmatter(&content, id);
    let file_count = collect_relative_files(dir)?.len();
    Ok(SkillSummary {
        id: id.to_string(),
        name,
        description,
        path: dir.to_string_lossy().to_string(),
        file_count,
    })
}

/// Extracts `name` and `description` from simple YAML frontmatter in `SKILL.md`.
pub fn parse_skill_frontmatter(content: &str, fallback_name: &str) -> (String, String) {
    let mut name = fallback_name.to_string();
    let mut description = String::new();

    let mut lines = content.lines();
    if lines.next().map(str::trim) != Some("---") {
        return (name, description);
    }

    let mut frontmatter = Vec::new();
    for line in lines {
        if line.trim() == "---" {
            break;
        }
        frontmatter.push(line);
    }

    let mut idx = 0;
    while idx < frontmatter.len() {
        let line = frontmatter[idx];
        if let Some(val) = line.strip_prefix("name:") {
            let cleaned = trim_yaml_scalar(val);
            if !cleaned.is_empty() {
                name = cleaned;
            }
        } else if let Some(val) = line.strip_prefix("description:") {
            let trimmed = val.trim();
            if trimmed == "|" || trimmed == ">" || trimmed == "|-" || trimmed == ">-" {
                let mut block = Vec::new();
                while idx + 1 < frontmatter.len()
                    && (frontmatter[idx + 1].starts_with(' ')
                        || frontmatter[idx + 1].starts_with('\t')
                        || frontmatter[idx + 1].trim().is_empty())
                {
                    idx += 1;
                    block.push(frontmatter[idx].trim());
                }
                description = block.join(" ").trim().to_string();
            } else {
                description = trim_yaml_scalar(val);
            }
        }
        idx += 1;
    }

    (name, description)
}

fn trim_yaml_scalar(raw: &str) -> String {
    let t = raw.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        return t[1..t.len() - 1].to_string();
    }
    t.to_string()
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct StoredMcpPackageFile {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    description: String,
    #[serde(rename = "mcpServers", default)]
    mcp_servers: BTreeMap<String, serde_json::Value>,
}

pub fn parse_mcp_json_str(raw: &str) -> Result<(String, BTreeMap<String, serde_json::Value>)> {
    let val: serde_json::Value = serde_json::from_str(raw)?;
    let obj = val
        .as_object()
        .ok_or_else(|| HelenaError::InvalidInput("MCP JSON must be an object".into()))?;
    let description = obj
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let servers_val = obj
        .get("mcpServers")
        .or_else(|| obj.get("servers"))
        .ok_or_else(|| {
            HelenaError::InvalidInput("MCP JSON must contain a top-level \"mcpServers\" object".into())
        })?;
    let servers_obj = servers_val.as_object().ok_or_else(|| {
        HelenaError::InvalidInput("\"mcpServers\" must be a JSON object".into())
    })?;
    let mut servers = BTreeMap::new();
    for (k, v) in servers_obj {
        if !k.trim().is_empty() && v.is_object() {
            servers.insert(k.clone(), v.clone());
        }
    }
    Ok((description, servers))
}

fn read_mcp_package_file(id: &str, path: &Path) -> Result<McpPackage> {
    let raw = fs::read_to_string(path)?;
    let (description, servers) = parse_mcp_json_str(&raw)?;
    Ok(McpPackage {
        id: id.to_string(),
        description,
        servers,
        path: path.to_string_lossy().to_string(),
    })
}

fn normalize_catalog_remote_url(raw: Option<&str>) -> Result<Option<String>> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(HelenaError::InvalidInput(
            "Remote repository URL cannot contain whitespace or control characters".to_string(),
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    let is_http = lower.starts_with("https://") || lower.starts_with("http://");
    let is_ssh = lower.starts_with("ssh://");
    let is_scp = trimmed.contains('@')
        && !trimmed.contains("://")
        && trimmed
            .split_once('@')
            .and_then(|(_, rest)| rest.split_once(':'))
            .is_some_and(|(host, path)| !host.is_empty() && !path.is_empty());

    if is_http || is_ssh {
        let after_scheme = trimmed.split_once("://").map(|(_, r)| r).unwrap_or("");
        let host_part = after_scheme.split('/').next().unwrap_or("");
        if host_part.is_empty() {
            return Err(HelenaError::InvalidInput(format!(
                "Remote repository URL '{trimmed}' is missing a hostname"
            )));
        }
        return Ok(Some(trimmed.to_string()));
    }
    if is_scp {
        return Ok(Some(trimmed.to_string()));
    }

    Err(HelenaError::InvalidInput(format!(
        "Remote repository URL '{trimmed}' must start with https:// (or http://, ssh://, git@host:path)"
    )))
}
