use helena_core::git::{
    ensure_project_worktrees, inspect_project_worktrees, probe_git_repo, probe_git_repos_batch,
    WorktreeState,
};
use helena_core::git_review::{
    get_repo_diff_summary, get_repo_file_diff, read_repo_file_full, DiffFileStatus, DiffMode,
};
use helena_core::store::validate_id;
use helena_core::importer::{
    import_ai_config, import_instructions_batch, import_skill_dir, import_skills_batch,
    scan_ai_config, scan_ai_config_with_store, scan_instructions_dir, scan_skills_dir,
    AiConfigImportOptions, InstructionImportItem, InstructionScanMode, SkillImportItem,
    SkillScanMode,
};
use helena_core::sync::{
    apply_sync, plan_sync, remove_sync, CODEX_AGENTS_MARKER, SYNC_MANIFEST_FILE,
};
use helena_core::workspace::{
    adopt_existing_workspace, scan_existing_workspace, WorkspaceAdoptRequest,
};
use helena_core::{
    AgentClient, HelenaStore, InstructionLayer, ProjectProfile, ProjectRepoBinding,
    RepoCatalogEntry, SyncMode,
};
use std::fs;
use std::path::Path;
use std::process::Command;
use tempfile::TempDir;

fn init_git_repo(dir: &Path, branch: &str) {
    fs::create_dir_all(dir).unwrap();
    let run = |args: &[&str]| {
        let status = Command::new("git")
            .env("GIT_TERMINAL_PROMPT", "0")
            .arg("-C")
            .arg(dir)
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?} failed");
    };
    run(&["init", "-b", branch]);
    run(&["config", "user.email", "dev@example.com"]);
    run(&["config", "user.name", "Helena Test"]);
    fs::write(dir.join("README.md"), "# Demo Repo\n").unwrap();
    run(&["add", "README.md"]);
    run(&["commit", "-m", "initial commit"]);
}

#[test]
fn store_resolves_three_layer_instructions_and_rejects_traversal() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();

    assert!(store.save_global_instruction("../evil", "nope").is_err());
    assert!(store.save_global_instruction(".hidden", "nope").is_err());

    store
        .save_global_instruction("style", "# Global Style\nKeep code simple.\n")
        .unwrap();
    store
        .upsert_repo(RepoCatalogEntry {
            id: "backend-api".into(),
            local_path: "/tmp/backend-api".into(),
            remote_url: None,
            default_branch: Some("main".into()),
            description: "API service".into(),
        })
        .unwrap();
    store
        .save_repo_instruction("backend-api", "# Backend API\nAlways run migrations.\n")
        .unwrap();

    let project = ProjectProfile {
        id: "demo-proj".into(),
        name: "Demo Project".into(),
        description: "Test project".into(),
        workspace_path: None,
        development_branch: None,
        clients: vec![AgentClient::GithubCopilot, AgentClient::Codex],
        skills: vec![],
        mcps: vec![],
        global_instructions: vec!["style".into()],
        repos: vec![ProjectRepoBinding {
            repo_id: "backend-api".into(),
            local_path_override: None,
            instructions_only: false,
        }],
        sync_mode: None,
        copilot_account: None,
    };
    store.save_project(project.clone()).unwrap();
    store
        .save_project_instruction("demo-proj", "scope", "# Project Scope\nStay focused.\n")
        .unwrap();

    let resolved = store.resolve_project_instructions(&project).unwrap();
    assert_eq!(resolved.len(), 3);
    assert_eq!(resolved[0].layer, InstructionLayer::Global);
    assert_eq!(resolved[0].id, "style");
    assert_eq!(resolved[1].layer, InstructionLayer::Repo);
    assert_eq!(resolved[1].id, "backend-api");
    assert_eq!(resolved[1].mapped_repo_id.as_deref(), Some("backend-api"));
    assert_eq!(resolved[2].layer, InstructionLayer::Project);
    assert_eq!(resolved[2].id, "scope");
}

#[test]
fn importer_handles_single_skill_and_ai_config_batch() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();

    // 1. Direct skill directory
    let single_skill = tmp.path().join("my-skill");
    fs::create_dir_all(single_skill.join("scripts")).unwrap();
    fs::write(
        single_skill.join("SKILL.md"),
        "---\nname: my-skill\ndescription: \"Reusable helper\"\n---\n# My Skill\n",
    )
    .unwrap();
    fs::write(single_skill.join("scripts/run.sh"), "#!/bin/sh\necho hi\n").unwrap();

    let imported = import_skill_dir(&store, &single_skill, None, false).unwrap();
    assert_eq!(imported.summary.id, "my-skill");
    assert_eq!(imported.summary.description, "Reusable helper");
    assert_eq!(imported.files.len(), 2);

    // 2. Mock ai-config repository layout
    let ai_cfg = tmp.path().join("mock-ai-config");
    fs::create_dir_all(ai_cfg.join("skills/lint/.github/skills/lint")).unwrap();
    fs::write(
        ai_cfg.join("skills/lint/.github/skills/lint/SKILL.md"),
        "---\nname: lint\ndescription: Linting SOP\n---\n# Lint\n",
    )
    .unwrap();
    // Archived skills should be ignored
    fs::create_dir_all(ai_cfg.join("skills/archive/old/.github/skills/old")).unwrap();
    fs::write(
        ai_cfg.join("skills/archive/old/.github/skills/old/SKILL.md"),
        "# Old\n",
    )
    .unwrap();

    fs::create_dir_all(ai_cfg.join("instructions/core/.github/instructions")).unwrap();
    fs::write(
        ai_cfg.join("instructions/core/.github/instructions/core.instructions.md"),
        "# Core Rules\n",
    )
    .unwrap();

    fs::create_dir_all(ai_cfg.join("repo-instructions/web-app/.github/instructions")).unwrap();
    fs::write(
        ai_cfg.join("repo-instructions/web-app/.github/instructions/web-app.instructions.md"),
        "# Web App Guardrails\n",
    )
    .unwrap();

    fs::create_dir_all(ai_cfg.join("configs")).unwrap();
    fs::write(
        ai_cfg.join("configs/repo.json"),
        r#"{"web-app": "/tmp/repos/web-app"}"#,
    )
    .unwrap();

    fs::create_dir_all(ai_cfg.join("projects/alpha/.github/instructions")).unwrap();
    fs::write(
        ai_cfg.join("projects/alpha/ai-project.json"),
        r#"{
  "description": "Alpha project",
  "development_branch": "feat/alpha",
  "global_skills": ["lint"],
  "global_instructions": ["core"],
  "agent_clients": ["github-copilot", "codex"],
  "repos": {"web-app": "/tmp/repos/web-app"}
}"#,
    )
    .unwrap();
    fs::write(
        ai_cfg.join("projects/alpha/.github/instructions/alpha.instructions.md"),
        "# Alpha Project Rules\n",
    )
    .unwrap();

    let scan = scan_ai_config(&ai_cfg).unwrap();
    assert_eq!(scan.skills.len(), 1);
    assert_eq!(scan.skills[0].id, "lint");
    assert_eq!(scan.global_instructions.len(), 1);
    assert_eq!(scan.repo_instructions.len(), 1);
    assert_eq!(scan.repos.len(), 1);
    assert_eq!(scan.projects.len(), 1);

    let report = import_ai_config(
        &store,
        &ai_cfg,
        &AiConfigImportOptions {
            import_projects: true,
            ..AiConfigImportOptions::default()
        },
    )
    .unwrap();
    assert_eq!(report.skills_imported, vec!["lint"]);
    assert_eq!(report.global_instructions_imported, vec!["core"]);
    assert_eq!(report.repo_instructions_imported, vec!["web-app"]);
    assert_eq!(report.repos_imported, vec!["web-app"]);
    assert_eq!(report.projects_imported, vec!["alpha"]);

    let proj = store.get_project("alpha").unwrap();
    assert_eq!(proj.development_branch.as_deref(), Some("feat/alpha"));
    assert_eq!(store.list_project_instructions("alpha").unwrap().len(), 1);
}

#[test]
fn sync_copy_and_symlink_modes_protect_unmanaged_files_and_remove_cleanly() {
    for mode in [SyncMode::Copy, SyncMode::Symlink] {
        let tmp = TempDir::new().unwrap();
        let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();
        let workspace = tmp.path().join("workspace");
        fs::create_dir_all(&workspace).unwrap();

        store
            .save_skill_md("triage", "---\nname: triage\ndescription: Triage\n---\n# Triage\n")
            .unwrap();
        store
            .save_global_instruction("base", "Global rule")
            .unwrap();
        store
            .save_repo_instruction("svc", "Repo rule")
            .unwrap();

        let mut project = ProjectProfile {
            id: "p1".into(),
            name: "Project 1".into(),
            description: String::new(),
            workspace_path: Some(workspace.to_string_lossy().to_string()),
            development_branch: None,
            clients: vec![AgentClient::GithubCopilot, AgentClient::Codex],
            skills: vec!["triage".into()],
            mcps: vec![],
            global_instructions: vec!["base".into()],
            repos: vec![ProjectRepoBinding {
                repo_id: "svc".into(),
                local_path_override: None,
                instructions_only: true,
            }],
            sync_mode: Some(mode),
            copilot_account: None,
        };
        store.save_project(project.clone()).unwrap();
        store
            .save_project_instruction("p1", "local", "Project rule")
            .unwrap();

        // Pre-existing user file should stay untouched forever
        fs::write(workspace.join("USER_NOTES.md"), "keep me").unwrap();

        // Apply sync
        let result = apply_sync(&store, "p1", None, false).unwrap();
        assert!(!result.plan.has_conflicts());
        assert!(workspace.join(SYNC_MANIFEST_FILE).is_file());
        assert!(workspace.join(".github/skills/triage/SKILL.md").exists());
        assert!(workspace.join(".agents/skills/triage/SKILL.md").exists());
        assert!(workspace
            .join(".github/instructions/global-base.instructions.md")
            .exists());
        assert!(workspace
            .join(".github/instructions/repo-svc.instructions.md")
            .exists());
        assert!(workspace
            .join(".github/instructions/project-local.instructions.md")
            .exists());

        let agents_md = fs::read_to_string(workspace.join("AGENTS.md")).unwrap();
        assert!(agents_md.starts_with(CODEX_AGENTS_MARKER));
        let g_idx = agents_md.find("Global rule").unwrap();
        let r_idx = agents_md.find("Repo rule").unwrap();
        let p_idx = agents_md.find("Project rule").unwrap();
        assert!(g_idx < r_idx && r_idx < p_idx);

        // Reapply plan should report everything unchanged
        let plan2 = plan_sync(&store, "p1", None).unwrap();
        assert!(!plan2.has_conflicts());
        assert!(plan2
            .changes
            .iter()
            .all(|c| c.kind == helena_core::sync::SyncChangeKind::Unchanged));

        // If user puts an unmanaged file where a newly selected skill will go, sync must conflict!
        store
            .save_skill_md("extra", "# Extra\n")
            .unwrap();
        fs::create_dir_all(workspace.join(".github/skills/extra")).unwrap();
        fs::write(workspace.join(".github/skills/extra/SKILL.md"), "user owned").unwrap();
        project.skills.push("extra".into());
        store.save_project(project.clone()).unwrap();

        let conflict_plan = plan_sync(&store, "p1", None).unwrap();
        assert!(conflict_plan.has_conflicts());
        assert!(apply_sync(&store, "p1", None, false).is_err());
        assert_eq!(
            fs::read_to_string(workspace.join(".github/skills/extra/SKILL.md")).unwrap(),
            "user owned"
        );

        // Remove sync cleans only Helena-managed files and leaves USER_NOTES + extra intact
        let removed = remove_sync(&workspace).unwrap();
        assert!(!removed.has_conflicts());
        assert!(!workspace.join("AGENTS.md").exists());
        assert!(!workspace.join(".github/skills/triage/SKILL.md").exists());
        assert!(!workspace.join(SYNC_MANIFEST_FILE).exists());
        assert_eq!(
            fs::read_to_string(workspace.join("USER_NOTES.md")).unwrap(),
            "keep me"
        );
        assert_eq!(
            fs::read_to_string(workspace.join(".github/skills/extra/SKILL.md")).unwrap(),
            "user owned"
        );
    }
}

#[test]
fn git_worktrees_create_preserve_and_detect_conflicts() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();
    let source_repo = tmp.path().join("source-app");
    let workspace = tmp.path().join("ws");
    fs::create_dir_all(&workspace).unwrap();

    init_git_repo(&source_repo, "main");
    // Uncommitted change in source checkout must remain untouched
    fs::write(source_repo.join("DIRTY.txt"), "source edit").unwrap();

    store
        .upsert_repo(RepoCatalogEntry {
            id: "app".into(),
            local_path: source_repo.to_string_lossy().to_string(),
            remote_url: None,
            default_branch: None,
            description: String::new(),
        })
        .unwrap();

    let project = ProjectProfile {
        id: "wt-test".into(),
        name: "WT Test".into(),
        description: String::new(),
        workspace_path: Some(workspace.to_string_lossy().to_string()),
        development_branch: Some("feat/worktree-check".into()),
        clients: vec![AgentClient::GithubCopilot],
        skills: vec![],
        mcps: vec![],
        global_instructions: vec![],
        repos: vec![ProjectRepoBinding {
            repo_id: "app".into(),
            local_path_override: None,
            instructions_only: false,
        }],
        sync_mode: Some(SyncMode::Copy),
        copilot_account: None,
    };
    store.save_project(project.clone()).unwrap();

    let before = inspect_project_worktrees(&store, &project, &workspace).unwrap();
    assert_eq!(before.len(), 1);
    assert_eq!(before[0].state, WorktreeState::Missing);

    let created = ensure_project_worktrees(&store, &project, &workspace).unwrap();
    assert_eq!(created[0].action, "created");

    let after = inspect_project_worktrees(&store, &project, &workspace).unwrap();
    assert_eq!(after[0].state, WorktreeState::Ready);
    assert_eq!(after[0].branch.as_deref(), Some("feat/worktree-check"));
    assert!(!after[0].dirty);

    // Local edits in worktree + source edits both preserved on reapply
    fs::write(workspace.join("app/LOCAL.txt"), "worktree edit").unwrap();
    let reapplied = ensure_project_worktrees(&store, &project, &workspace).unwrap();
    assert_eq!(reapplied[0].action, "preserved");
    assert_eq!(
        fs::read_to_string(workspace.join("app/LOCAL.txt")).unwrap(),
        "worktree edit"
    );
    assert_eq!(
        fs::read_to_string(source_repo.join("DIRTY.txt")).unwrap(),
        "source edit"
    );

    // Unrelated directory at target path causes conflict
    let conflict_ws = tmp.path().join("ws-conflict");
    fs::create_dir_all(conflict_ws.join("app")).unwrap();
    let inspected_conflict = inspect_project_worktrees(&store, &project, &conflict_ws).unwrap();
    assert_eq!(inspected_conflict[0].state, WorktreeState::Conflict);
    assert!(ensure_project_worktrees(&store, &project, &conflict_ws).is_err());
}

#[test]
fn scan_and_batch_import_skills_recursive_mode() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();
    let drop_dir = tmp.path().join("unstructured");

    // Nested arbitrary skills (including lowercase skill.md, helper subdirs, duplicate folder names, and skipped dirs)
    fs::create_dir_all(drop_dir.join("team-a/deep/deploy/scripts")).unwrap();
    fs::write(
        drop_dir.join("team-a/deep/deploy/SKILL.md"),
        "---\nname: Deploy A\ndescription: Team A deploy workflow\n---\n# Deploy A\n",
    )
    .unwrap();
    fs::write(drop_dir.join("team-a/deep/deploy/scripts/run.sh"), "#!/bin/sh\n").unwrap();
    // Helper subdirectory containing a fixture SKILL.md should be pruned and NOT emitted as a second skill.
    fs::create_dir_all(drop_dir.join("team-a/deep/deploy/examples/nested")).unwrap();
    fs::write(
        drop_dir.join("team-a/deep/deploy/examples/nested/SKILL.md"),
        "# Fixture\n",
    )
    .unwrap();

    fs::create_dir_all(drop_dir.join("team-b/deploy")).unwrap();
    fs::write(
        drop_dir.join("team-b/deploy/skill.md"),
        "---\nname: Deploy B\ndescription: Lowercase skill file\n---\n# Deploy B\n",
    )
    .unwrap();

    // Ignored directories
    fs::create_dir_all(drop_dir.join("node_modules/ignored-skill")).unwrap();
    fs::write(drop_dir.join("node_modules/ignored-skill/SKILL.md"), "# Ignored\n").unwrap();
    fs::create_dir_all(drop_dir.join("archive/old-skill")).unwrap();
    fs::write(drop_dir.join("archive/old-skill/SKILL.md"), "# Old\n").unwrap();

    let scan = scan_skills_dir(&store, &drop_dir, SkillScanMode::Recursive, false).unwrap();
    assert_eq!(scan.candidates.len(), 2);
    let ids: Vec<&str> = scan.candidates.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ids, vec!["deploy", "deploy-2"]);
    assert!(scan.candidates.iter().all(|c| !c.already_exists));

    // Enabling archive includes the archived skill
    let scan_with_archive =
        scan_skills_dir(&store, &drop_dir, SkillScanMode::Recursive, true).unwrap();
    assert_eq!(scan_with_archive.candidates.len(), 3);

    // Batch import all 2 discovered skills
    let items: Vec<SkillImportItem> = scan
        .candidates
        .iter()
        .map(|c| SkillImportItem {
            id: c.id.clone(),
            source_path: c.source_path.clone(),
        })
        .collect();
    let report = import_skills_batch(&store, &items, false).unwrap();
    assert_eq!(report.imported.len(), 2);
    assert!(report.skipped.is_empty());
    assert!(report.failed.is_empty());

    // Lowercase `skill.md` must be normalized to canonical `SKILL.md`
    let second = store.get_skill("deploy-2").unwrap();
    assert_eq!(second.summary.name, "Deploy B");
    assert!(store.skill_dir("deploy-2").unwrap().join("SKILL.md").is_file());

    // Re-importing without overwrite skips existing skills; re-scan marks `already_exists`
    let report_skip = import_skills_batch(&store, &items, false).unwrap();
    assert!(report_skip.imported.is_empty());
    assert_eq!(report_skip.skipped.len(), 2);

    let rescan = scan_skills_dir(&store, &drop_dir, SkillScanMode::Recursive, false).unwrap();
    assert!(rescan.candidates.iter().all(|c| c.already_exists));
}

#[test]
fn scan_and_batch_import_skills_stow_mode() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();
    let repo_root = tmp.path().join("my-ai-config");
    let skills_root = repo_root.join("skills");

    // Single-skill Stow package
    fs::create_dir_all(skills_root.join("ripgrep/.github/skills/ripgrep")).unwrap();
    fs::write(
        skills_root.join("ripgrep/.github/skills/ripgrep/SKILL.md"),
        "---\nname: ripgrep\ndescription: Fast search\n---\n# ripgrep\n",
    )
    .unwrap();

    // Multi-skill Stow bundle package
    fs::create_dir_all(skills_root.join("bundle/.github/skills/sub-one")).unwrap();
    fs::write(
        skills_root.join("bundle/.github/skills/sub-one/SKILL.md"),
        "---\nname: sub-one\ndescription: First bundled skill\n---\n# sub-one\n",
    )
    .unwrap();
    fs::create_dir_all(skills_root.join("bundle/.github/skills/sub-two")).unwrap();
    fs::write(
        skills_root.join("bundle/.github/skills/sub-two/SKILL.md"),
        "---\nname: sub-two\ndescription: Second bundled skill\n---\n# sub-two\n",
    )
    .unwrap();

    // Alternative client Stow container (.agents/skills)
    fs::create_dir_all(skills_root.join("codex-pkg/.agents/skills/codex-helper")).unwrap();
    fs::write(
        skills_root.join("codex-pkg/.agents/skills/codex-helper/SKILL.md"),
        "---\nname: codex-helper\ndescription: Helper\n---\n# codex-helper\n",
    )
    .unwrap();

    // Archived Stow package (excluded by default)
    fs::create_dir_all(skills_root.join("archive/legacy/.github/skills/legacy-skill")).unwrap();
    fs::write(
        skills_root.join("archive/legacy/.github/skills/legacy-skill/SKILL.md"),
        "# Legacy\n",
    )
    .unwrap();

    // 1. Scanning the ai-config root resolves `skills/` automatically
    let from_root = scan_skills_dir(&store, &repo_root, SkillScanMode::Stow, false).unwrap();
    let root_ids: Vec<&str> = from_root.candidates.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(root_ids, vec!["codex-helper", "ripgrep", "sub-one", "sub-two"]);
    let sub_one = from_root
        .candidates
        .iter()
        .find(|c| c.id == "sub-one")
        .unwrap();
    assert_eq!(sub_one.package_name.as_deref(), Some("bundle"));

    // 2. Scanning `skills/` directly with archive enabled includes `legacy-skill`
    let from_skills = scan_skills_dir(&store, &skills_root, SkillScanMode::Stow, true).unwrap();
    assert_eq!(from_skills.candidates.len(), 5);
    assert!(from_skills.candidates.iter().any(|c| c.id == "legacy-skill"));

    // 3. Scanning a single multi-skill Stow bundle directly returns all bundled skills
    let from_bundle = scan_skills_dir(
        &store,
        skills_root.join("bundle"),
        SkillScanMode::Stow,
        false,
    )
    .unwrap();
    let bundle_ids: Vec<&str> = from_bundle.candidates.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(bundle_ids, vec!["sub-one", "sub-two"]);
    assert!(from_bundle
        .candidates
        .iter()
        .all(|c| c.package_name.as_deref() == Some("bundle")));

    // 4. Batch import selected subset from the bundle
    let items: Vec<SkillImportItem> = from_bundle
        .candidates
        .iter()
        .map(|c| SkillImportItem {
            id: c.id.clone(),
            source_path: c.source_path.clone(),
        })
        .collect();
    let report = import_skills_batch(&store, &items, false).unwrap();
    assert_eq!(report.imported, vec!["sub-one", "sub-two"]);
    assert!(store.get_skill("sub-one").is_ok());
    assert!(store.get_skill("sub-two").is_ok());
}

#[test]
fn instruction_scan_and_batch_import_supports_recursive_and_stow_modes() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();

    // Build an unstructured tree for Recursive mode
    let loose = tmp.path().join("loose-notes");
    fs::create_dir_all(loose.join("nested/team")).unwrap();
    fs::create_dir_all(loose.join("node_modules/ignored-pkg")).unwrap();
    fs::write(loose.join("coding-style.instructions.md"), "# Coding Style\nBe concise.\n").unwrap();
    fs::write(loose.join("nested/team/review-rules.md"), "# Review Rules\nCheck edge cases.\n").unwrap();
    fs::write(loose.join("README.md"), "# Ignored Readme\n").unwrap();
    fs::write(loose.join("SKILL.md"), "# Ignored Skill\n").unwrap();
    fs::write(loose.join("node_modules/ignored-pkg/bad.md"), "# Ignored\n").unwrap();

    let rec = scan_instructions_dir(
        &store,
        &loose,
        InstructionScanMode::Recursive,
        InstructionLayer::Global,
        None,
    )
    .unwrap();
    let rec_ids: Vec<&str> = rec.candidates.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(rec_ids, vec!["coding-style", "review-rules"]);

    let batch_items: Vec<InstructionImportItem> = rec
        .candidates
        .iter()
        .map(|c| InstructionImportItem {
            id: c.id.clone(),
            source_path: c.source_path.clone(),
            project_id: None,
        })
        .collect();
    let r1 = import_instructions_batch(&store, InstructionLayer::Global, None, &batch_items, false)
        .unwrap();
    assert_eq!(r1.imported, vec!["coding-style", "review-rules"]);
    assert!(r1.skipped.is_empty());

    // Re-importing with overwrite=false skips existing docs
    let r2 = import_instructions_batch(&store, InstructionLayer::Global, None, &batch_items, false)
        .unwrap();
    assert!(r2.imported.is_empty());
    assert_eq!(r2.skipped, vec!["coding-style", "review-rules"]);

    // Build a Stow-structured ai-config layout for Stow mode
    let stow_root = tmp.path().join("stow-root");
    fs::create_dir_all(stow_root.join("instructions/core/.github/instructions")).unwrap();
    fs::write(
        stow_root.join("instructions/core/.github/instructions/core.instructions.md"),
        "# Core Rules\n",
    )
    .unwrap();
    fs::create_dir_all(stow_root.join("repo-instructions/backend-api/.github/instructions"))
        .unwrap();
    fs::write(
        stow_root.join("repo-instructions/backend-api/.github/instructions/backend-api.instructions.md"),
        "# Backend API Rules\n",
    )
    .unwrap();

    let stow_global = scan_instructions_dir(
        &store,
        &stow_root,
        InstructionScanMode::Stow,
        InstructionLayer::Global,
        None,
    )
    .unwrap();
    assert_eq!(
        stow_global
            .candidates
            .iter()
            .map(|c| c.id.as_str())
            .collect::<Vec<_>>(),
        vec!["core"]
    );

    let stow_repo = scan_instructions_dir(
        &store,
        &stow_root,
        InstructionScanMode::Stow,
        InstructionLayer::Repo,
        None,
    )
    .unwrap();
    assert_eq!(
        stow_repo
            .candidates
            .iter()
            .map(|c| c.id.as_str())
            .collect::<Vec<_>>(),
        vec!["backend-api"]
    );

    let repo_items = vec![InstructionImportItem {
        id: stow_repo.candidates[0].id.clone(),
        source_path: stow_repo.candidates[0].source_path.clone(),
        project_id: None,
    }];
    let rr =
        import_instructions_batch(&store, InstructionLayer::Repo, None, &repo_items, true).unwrap();
    assert_eq!(rr.imported, vec!["backend-api"]);
    assert_eq!(store.list_repo_instructions().unwrap().len(), 1);
}

#[test]
fn read_skill_file_reads_nested_asset_and_blocks_path_traversal() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();

    let src = tmp.path().join("src-skill");
    fs::create_dir_all(src.join("scripts")).unwrap();
    fs::write(src.join("SKILL.md"), "# Helper Skill\n").unwrap();
    fs::write(src.join("scripts/run.sh"), "#!/bin/sh\necho ok\n").unwrap();

    import_skill_dir(&store, &src, Some("helper"), true).unwrap();
    let body = store.read_skill_file("helper", "scripts/run.sh").unwrap();
    assert!(body.contains("echo ok"));

    assert!(store.read_skill_file("helper", "../outside.txt").is_err());
    assert!(store.read_skill_file("helper", "/etc/hosts").is_err());
}

#[test]
fn preview_effective_instructions_merges_three_layers_in_exact_order() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();

    store
        .save_global_instruction("base-standards", "# Base Standards\n")
        .unwrap();
    store
        .save_repo_instruction("svc-auth", "# Auth Repo Rules\n")
        .unwrap();

    let project = ProjectProfile {
        id: "alpha".to_string(),
        name: "Alpha".to_string(),
        description: String::new(),
        workspace_path: None,
        development_branch: None,
        clients: vec![AgentClient::GithubCopilot, AgentClient::Codex],
        skills: vec![],
        mcps: vec![],
        global_instructions: vec!["base-standards".to_string()],
        repos: vec![ProjectRepoBinding {
            repo_id: "svc-auth".to_string(),
            local_path_override: None,
            instructions_only: true,
        }],
        sync_mode: None,
        copilot_account: None,
    };
    store.save_project(project).unwrap();
    store
        .save_project_instruction("alpha", "local-override", "# Project Override\n")
        .unwrap();

    let preview = store.preview_effective_instructions("alpha").unwrap();
    let ids: Vec<(&str, InstructionLayer)> = preview
        .layers
        .iter()
        .map(|e| (e.id.as_str(), e.layer))
        .collect();
    assert_eq!(
        ids,
        vec![
            ("base-standards", InstructionLayer::Global),
            ("svc-auth", InstructionLayer::Repo),
            ("local-override", InstructionLayer::Project),
        ]
    );
    assert_eq!(preview.copilot_files.len(), 3);
    assert!(preview.codex_agents_md.starts_with(CODEX_AGENTS_MARKER));

    let pos_g = preview.codex_agents_md.find("# Base Standards").unwrap();
    let pos_r = preview.codex_agents_md.find("# Auth Repo Rules").unwrap();
    let pos_p = preview.codex_agents_md.find("# Project Override").unwrap();
    assert!(pos_g < pos_r && pos_r < pos_p);
}

#[test]
fn probe_git_repo_detects_valid_dirty_non_git_and_missing() {
    let tmp = TempDir::new().unwrap();
    let repo_dir = tmp.path().join("demo-repo");
    init_git_repo(&repo_dir, "main");

    let clean = probe_git_repo(&repo_dir);
    assert!(clean.exists);
    assert!(clean.is_git_repo);
    assert_eq!(clean.current_branch.as_deref(), Some("main"));
    assert_eq!(clean.default_branch.as_deref(), Some("main"));
    assert!(!clean.dirty);

    fs::write(repo_dir.join("dirty.txt"), "untracked").unwrap();
    let dirty = probe_git_repo(&repo_dir);
    assert!(dirty.dirty);

    let plain = tmp.path().join("plain-dir");
    fs::create_dir_all(&plain).unwrap();
    let non_git = probe_git_repo(&plain);
    assert!(non_git.exists);
    assert!(!non_git.is_git_repo);

    let missing = probe_git_repo(tmp.path().join("does-not-exist"));
    assert!(!missing.exists);
    assert!(!missing.is_git_repo);

    // Batch probing preserves input ordering across mixed valid/non-git/missing paths.
    let batch_paths = vec![
        tmp.path().join("does-not-exist").to_string_lossy().to_string(),
        repo_dir.to_string_lossy().to_string(),
        plain.to_string_lossy().to_string(),
    ];
    let batch = probe_git_repos_batch(&batch_paths);
    assert_eq!(batch.len(), 3);
    assert!(!batch[0].exists && !batch[0].is_git_repo);
    assert!(batch[1].exists && batch[1].is_git_repo && batch[1].dirty);
    assert_eq!(batch[1].current_branch.as_deref(), Some("main"));
    assert_eq!(batch[1].default_branch.as_deref(), Some("main"));
    assert!(batch[2].exists && !batch[2].is_git_repo);
}

#[test]
fn adopt_existing_workspace_discovers_worktrees_layers_and_migrates_legacy_links() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();

    // 1. Source Git repository + real worktree inside an existing workspace
    let source_repo = tmp.path().join("repos/service-core");
    init_git_repo(&source_repo, "master");

    let workspace = tmp.path().join("existing-workspace");
    fs::create_dir_all(&workspace).unwrap();
    let wt_status = Command::new("git")
        .env("GIT_TERMINAL_PROMPT", "0")
        .arg("-C")
        .arg(&source_repo)
        .args([
            "worktree",
            "add",
            "-b",
            "feat/legacy-work",
            workspace.join("service-core").to_str().unwrap(),
            "master",
        ])
        .status()
        .unwrap();
    assert!(wt_status.success());

    // 2. Populate legacy external skill/instruction sources and workspace files
    let legacy_sources = tmp.path().join("legacy-ai-config");
    fs::create_dir_all(legacy_sources.join("skills/triage")).unwrap();
    fs::write(
        legacy_sources.join("skills/triage/SKILL.md"),
        "---\nname: triage\ndescription: Legacy triage skill\n---\n# Triage\n",
    )
    .unwrap();
    fs::create_dir_all(legacy_sources.join("global-inst")).unwrap();
    fs::write(
        legacy_sources.join("global-inst/team-rules.instructions.md"),
        "# Team Rules\n",
    )
    .unwrap();

    fs::create_dir_all(workspace.join(".github/skills")).unwrap();
    fs::create_dir_all(workspace.join(".github/instructions")).unwrap();

    // Create symlinked skill & global instruction on Unix (or copy on Windows)
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(
            legacy_sources.join("skills/triage"),
            workspace.join(".github/skills/triage"),
        )
        .unwrap();
        std::os::unix::fs::symlink(
            legacy_sources.join("global-inst/team-rules.instructions.md"),
            workspace.join(".github/instructions/team-rules.instructions.md"),
        )
        .unwrap();
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(workspace.join(".github/skills/triage")).unwrap();
        fs::copy(
            legacy_sources.join("skills/triage/SKILL.md"),
            workspace.join(".github/skills/triage/SKILL.md"),
        )
        .unwrap();
        fs::copy(
            legacy_sources.join("global-inst/team-rules.instructions.md"),
            workspace.join(".github/instructions/team-rules.instructions.md"),
        )
        .unwrap();
    }

    // Repo-specific instruction (matches worktree folder name `service-core`) + Project-local instruction
    fs::write(
        workspace.join(".github/instructions/service-core.instructions.md"),
        "# Service Core Repo Guidelines\n",
    )
    .unwrap();
    fs::write(
        workspace.join(".github/instructions/sprint-notes.instructions.md"),
        "# Sprint Notes\n",
    )
    .unwrap();

    // Legacy ai-project.json + ai-sync.sh-marked AGENTS.md
    fs::write(
        workspace.join("ai-project.json"),
        r#"{
          "description": "Existing workspace project",
          "development_branch": "feat/legacy-work",
          "global_skills": ["triage"],
          "global_instructions": ["team-rules"],
          "agent_clients": ["github-copilot", "codex"],
          "repos": { "service-core": "" }
        }"#,
    )
    .unwrap();
    fs::write(
        workspace.join("AGENTS.md"),
        "<!-- Managed by ai-sync.sh (Codex) -->\n# Old rendered AGENTS\n",
    )
    .unwrap();

    // 3. Scan existing workspace
    let scan = scan_existing_workspace(&store, &workspace).unwrap();
    assert!(scan.has_ai_project_json);
    assert_eq!(scan.development_branch.as_deref(), Some("feat/legacy-work"));
    assert!(!scan.has_unmanaged_agents_md);
    assert!(scan.legacy_managed_paths.iter().any(|p| p == "AGENTS.md"));
    assert_eq!(scan.skills.len(), 1);
    assert_eq!(scan.skills[0].id, "triage");
    assert_eq!(scan.repos.len(), 1);
    assert_eq!(scan.repos[0].id, "service-core");
    assert!(scan.repos[0].is_worktree);
    assert_eq!(
        fs::canonicalize(&scan.repos[0].source_repo_path).unwrap(),
        fs::canonicalize(&source_repo).unwrap()
    );

    let find_layer = |id: &str| {
        scan.instructions
            .iter()
            .find(|i| i.id == id)
            .map(|i| i.layer)
    };
    assert_eq!(find_layer("team-rules"), Some(InstructionLayer::Global));
    assert_eq!(find_layer("service-core"), Some(InstructionLayer::Repo));
    assert_eq!(find_layer("sprint-notes"), Some(InstructionLayer::Project));

    // 4. Adopt workspace with legacy link takeover + immediate sync
    let report = adopt_existing_workspace(
        &store,
        WorkspaceAdoptRequest {
            workspace_path: workspace.to_string_lossy().to_string(),
            project_id: "adopted-demo".to_string(),
            name: "Adopted Demo".to_string(),
            description: scan.description.clone(),
            development_branch: scan.development_branch.clone(),
            clients: vec![AgentClient::GithubCopilot, AgentClient::Codex],
            sync_mode: Some(SyncMode::Copy),
            skill_ids: vec!["triage".to_string()],
            global_instruction_ids: vec!["team-rules".to_string()],
            repo_instruction_ids: vec!["service-core".to_string()],
            project_instruction_ids: vec!["sprint-notes".to_string()],
            repo_ids: vec!["service-core".to_string()],
            overwrite_library_items: true,
            take_over_legacy_links: true,
            run_sync_after: true,
        },
    )
    .unwrap();

    assert_eq!(report.imported_skills, vec!["triage"]);
    assert_eq!(report.imported_global_instructions, vec!["team-rules"]);
    assert_eq!(report.imported_repo_instructions, vec!["service-core"]);
    assert_eq!(report.imported_project_instructions, vec!["sprint-notes"]);
    assert_eq!(report.registered_repos, vec!["service-core"]);
    assert!(report.migrated_legacy_paths.iter().any(|p| p == "AGENTS.md"));
    assert!(report.sync_result.is_some());

    // AGENTS.md is now owned by Helena
    let agents_body = fs::read_to_string(workspace.join("AGENTS.md")).unwrap();
    assert!(agents_body.starts_with(CODEX_AGENTS_MARKER));
    assert!(agents_body.contains("# Team Rules"));
    assert!(agents_body.contains("# Service Core Repo Guidelines"));
    assert!(agents_body.contains("# Sprint Notes"));

    // Subsequent sync plan is clean with zero conflicts
    let post_plan = plan_sync(&store, "adopted-demo", None).unwrap();
    assert!(!post_plan.has_conflicts());
}

#[test]
fn adopt_existing_workspace_never_overwrites_user_authored_agents_md() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();

    let workspace = tmp.path().join("custom-ws");
    fs::create_dir_all(&workspace).unwrap();
    let custom_content = "# My Hand-Written AGENTS.md\nDo not delete me.\n";
    fs::write(workspace.join("AGENTS.md"), custom_content).unwrap();

    let scan = scan_existing_workspace(&store, &workspace).unwrap();
    assert!(scan.has_unmanaged_agents_md);
    assert!(!scan.legacy_managed_paths.iter().any(|p| p == "AGENTS.md"));

    let report = adopt_existing_workspace(
        &store,
        WorkspaceAdoptRequest {
            workspace_path: workspace.to_string_lossy().to_string(),
            project_id: "custom-ws".to_string(),
            name: "Custom WS".to_string(),
            description: String::new(),
            development_branch: None,
            clients: vec![AgentClient::GithubCopilot],
            sync_mode: Some(SyncMode::Copy),
            skill_ids: vec![],
            global_instruction_ids: vec![],
            repo_instruction_ids: vec![],
            project_instruction_ids: vec![],
            repo_ids: vec![],
            overwrite_library_items: false,
            take_over_legacy_links: true,
            run_sync_after: false,
        },
    )
    .unwrap();
    assert!(report.migrated_legacy_paths.is_empty());
    assert_eq!(
        fs::read_to_string(workspace.join("AGENTS.md")).unwrap(),
        custom_content
    );
}

#[test]
fn validate_id_rejects_windows_reserved_names() {
    assert!(validate_id("CON").is_err());
    assert!(validate_id("nul").is_err());
    assert!(validate_id("COM1.txt").is_err());
    assert!(validate_id("lpt9").is_err());
    assert!(validate_id("console-tool").is_ok());
}

#[test]
fn sync_rejects_path_traversal_in_manifest() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();
    let workspace = tmp.path().join("ws");
    fs::create_dir_all(&workspace).unwrap();

    let outside_secret = tmp.path().join("outside-file.txt");
    fs::write(&outside_secret, "must survive").unwrap();

    let project = ProjectProfile {
        id: "safe-proj".to_string(),
        name: "Safe Proj".to_string(),
        description: String::new(),
        workspace_path: Some(workspace.to_string_lossy().to_string()),
        development_branch: None,
        clients: vec![AgentClient::GithubCopilot],
        skills: vec![],
        mcps: vec![],
        global_instructions: vec![],
        repos: vec![],
        sync_mode: Some(SyncMode::Copy),
        copilot_account: None,
    };
    store.save_project(project).unwrap();

    // Craft a malicious sync manifest attempting path traversal outside workspace.
    let poisoned = r#"{
        "project_id": "safe-proj",
        "sync_mode": "copy",
        "entries": [
            { "relative_path": "../outside-file.txt", "kind": "file", "mode": "copy" }
        ]
    }"#;
    fs::write(workspace.join(SYNC_MANIFEST_FILE), poisoned).unwrap();

    assert!(plan_sync(&store, "safe-proj", None).is_err());
    assert!(remove_sync(&workspace).is_err());
    assert_eq!(fs::read_to_string(&outside_secret).unwrap(), "must survive");
}

#[test]
fn import_skill_dir_self_overwrite_preserves_content() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();
    store
        .save_skill_md("self-skill", "# Self Skill\n\nKeep this content.\n")
        .unwrap();

    let existing_dir = store.skill_dir("self-skill").unwrap();
    let imported = import_skill_dir(&store, &existing_dir, Some("self-skill"), true).unwrap();
    assert_eq!(imported.summary.id, "self-skill");
    let after = store.get_skill("self-skill").unwrap();
    assert!(after.skill_md.contains("Keep this content."));
}

#[test]
fn git_review_blocks_option_injection_and_symlink_escape() {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("repo");
    init_git_repo(&repo, "main");

    let outside = tmp.path().join("secret.txt");
    fs::write(&outside, "top-secret").unwrap();

    // Reject option injection in base_ref
    assert!(get_repo_diff_summary(&repo, DiffMode::WorkingTree, Some("--output=/tmp/pwn")).is_err());
    assert!(get_repo_file_diff(&repo, "README.md", DiffMode::Committed, Some("-x")).is_err());

    // Reject path traversal and symlinks pointing outside the repo
    assert!(read_repo_file_full(&repo, "../secret.txt", DiffMode::WorkingTree, None).is_err());

    #[cfg(unix)]
    {
        // File symlink pointing outside repo must never read target secret contents.
        std::os::unix::fs::symlink(&outside, repo.join("escape.txt")).unwrap();
        let sym = read_repo_file_full(&repo, "escape.txt", DiffMode::WorkingTree, None).unwrap();
        assert!(sym.content.starts_with("symlink ->"));
        assert!(!sym.content.contains("top-secret"));

        // Symlinked directory escaping the repository root must be rejected outright.
        std::os::unix::fs::symlink(tmp.path(), repo.join("escape-dir")).unwrap();
        assert!(
            read_repo_file_full(&repo, "escape-dir/secret.txt", DiffMode::WorkingTree, None)
                .is_err()
        );
    }
}

#[test]
fn git_review_handles_renames_and_committed_head_read() {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("repo");
    init_git_repo(&repo, "main");

    let run = |args: &[&str]| {
        let status = Command::new("git")
            .env("GIT_TERMINAL_PROMPT", "0")
            .arg("-C")
            .arg(&repo)
            .args(args)
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?} failed");
    };

    // Give README.md enough lines so git -M recognizes a rename after appending a line.
    fs::write(
        repo.join("README.md"),
        "# Project\nline 1\nline 2\nline 3\nline 4\nline 5\n",
    )
    .unwrap();
    run(&["add", "-A"]);
    run(&["commit", "-m", "expand README"]);

    run(&["checkout", "-b", "feat/rename-check"]);
    run(&["mv", "README.md", "DOCS.md"]);
    fs::write(
        repo.join("DOCS.md"),
        "# Project\nline 1\nline 2\nline 3\nline 4\nline 5\n# renamed & committed\n",
    )
    .unwrap();
    run(&["add", "-A"]);
    run(&["commit", "-m", "rename README to DOCS"]);

    // Add an uncommitted edit on top of HEAD to verify Committed mode reads HEAD, not working tree.
    fs::write(repo.join("DOCS.md"), "# dirty working tree\n").unwrap();

    let summary = get_repo_diff_summary(&repo, DiffMode::Committed, Some("main")).unwrap();
    let renamed = summary
        .files
        .iter()
        .find(|f| f.path == "DOCS.md")
        .expect("renamed file DOCS.md should appear in summary");
    assert_eq!(renamed.status, DiffFileStatus::Renamed);
    assert_eq!(renamed.old_path.as_deref(), Some("README.md"));

    let committed_full =
        read_repo_file_full(&repo, "DOCS.md", DiffMode::Committed, Some("main")).unwrap();
    assert!(committed_full.content.contains("# renamed & committed"));
    assert!(!committed_full.content.contains("# dirty working tree"));
}

#[test]
fn project_instructions_import_matches_workspace_last_folder_and_skips_unmatched() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();

    // Project 1: id and display name differ from workspace last folder.
    let ws_matched = tmp
        .path()
        .join("workspaces")
        .join("PROJ-101-python312-workflow");
    fs::create_dir_all(&ws_matched).unwrap();
    store
        .save_project(ProjectProfile {
            id: "py312-work".into(),
            name: "Python 3.12 Upgrade".into(),
            description: String::new(),
            workspace_path: Some(ws_matched.to_string_lossy().to_string()),
            development_branch: None,
            clients: vec![AgentClient::GithubCopilot],
            skills: vec![],
            mcps: vec![],
            global_instructions: vec![],
            repos: vec![],
            sync_mode: None,
            copilot_account: None,
        })
        .unwrap();

    // Project 2: display name deliberately equals an unmatched ai-config folder name to prove we
    // never match on editable display `name`.
    let ws_other = tmp.path().join("workspaces").join("unrelated-dir");
    fs::create_dir_all(&ws_other).unwrap();
    store
        .save_project(ProjectProfile {
            id: "other-proj".into(),
            name: "orphan-project".into(),
            description: String::new(),
            workspace_path: Some(ws_other.to_string_lossy().to_string()),
            development_branch: None,
            clients: vec![AgentClient::GithubCopilot],
            skills: vec![],
            mcps: vec![],
            global_instructions: vec![],
            repos: vec![],
            sync_mode: None,
            copilot_account: None,
        })
        .unwrap();

    // Build ai-config layout with matched + unmatched project-level instructions.
    let ai_cfg = tmp.path().join("ai-config");
    fs::create_dir_all(
        ai_cfg.join("projects/PROJ-101-python312-workflow/.github/instructions"),
    )
    .unwrap();
    fs::write(
        ai_cfg.join("projects/PROJ-101-python312-workflow/.github/instructions/PROJ-101.instructions.md"),
        "# PROJ-101 Rules\nUse Python 3.12.\n",
    )
    .unwrap();
    fs::create_dir_all(ai_cfg.join("projects/orphan-project/.github/instructions")).unwrap();
    fs::write(
        ai_cfg.join("projects/orphan-project/.github/instructions/orphan.instructions.md"),
        "# Orphan Rules\n",
    )
    .unwrap();

    // 1. scan_ai_config_with_store matches workspace last folder and flags unmatched.
    let scan = scan_ai_config_with_store(&store, &ai_cfg).unwrap();
    assert_eq!(scan.project_instructions.len(), 2);
    let matched = scan
        .project_instructions
        .iter()
        .find(|i| i.source_project_folder == "PROJ-101-python312-workflow")
        .unwrap();
    assert_eq!(matched.instruction_id, "PROJ-101");
    assert_eq!(matched.matched_project_id.as_deref(), Some("py312-work"));
    assert_eq!(
        matched.matched_workspace_folder.as_deref(),
        Some("PROJ-101-python312-workflow")
    );
    assert!(!matched.already_exists);

    let unmatched = scan
        .project_instructions
        .iter()
        .find(|i| i.source_project_folder == "orphan-project")
        .unwrap();
    assert!(unmatched.matched_project_id.is_none());

    // 2. import_ai_config with import_project_instructions=true and import_projects=false
    //    imports only matched project instructions and never creates a new project.
    let report = import_ai_config(
        &store,
        &ai_cfg,
        &AiConfigImportOptions {
            import_skills: false,
            import_mcps: false,
            import_global_instructions: false,
            import_repo_instructions: false,
            import_project_instructions: true,
            import_repos: false,
            import_projects: false,
            overwrite: false,
        },
    )
    .unwrap();
    assert_eq!(
        report.project_instructions_imported,
        vec!["py312-work/PROJ-101"]
    );
    assert_eq!(
        report.project_instructions_unmatched,
        vec!["orphan-project/orphan"]
    );
    assert_eq!(store.list_projects().unwrap().len(), 2);
    let snap = store.snapshot().unwrap();
    assert_eq!(snap.project_instructions.len(), 1);
    assert_eq!(
        snap.project_instructions[0].project_id.as_deref(),
        Some("py312-work")
    );
    assert_eq!(snap.project_instructions[0].id, "PROJ-101");

    // 3. InstructionsView batch scan (Stow mode, project_id=None) also matches workspace last
    //    folder, keeps file stem as ID, marks already_exists, and leaves unmatched unselected.
    let stow_scan = scan_instructions_dir(
        &store,
        &ai_cfg,
        InstructionScanMode::Stow,
        InstructionLayer::Project,
        None,
    )
    .unwrap();
    assert_eq!(stow_scan.candidates.len(), 2);
    let c_matched = stow_scan
        .candidates
        .iter()
        .find(|c| c.id == "PROJ-101")
        .unwrap();
    assert_eq!(c_matched.target_project_id.as_deref(), Some("py312-work"));
    assert_eq!(
        c_matched.matched_workspace_folder.as_deref(),
        Some("PROJ-101-python312-workflow")
    );
    assert!(c_matched.already_exists);

    let c_unmatched = stow_scan
        .candidates
        .iter()
        .find(|c| c.id == "orphan")
        .unwrap();
    assert!(c_unmatched.target_project_id.is_none());

    // Batch import with overwrite=true updates matched and skips unmatched cleanly.
    let batch_report = import_instructions_batch(
        &store,
        InstructionLayer::Project,
        None,
        &[
            InstructionImportItem {
                id: c_matched.id.clone(),
                source_path: c_matched.source_path.clone(),
                project_id: c_matched.target_project_id.clone(),
            },
            InstructionImportItem {
                id: c_unmatched.id.clone(),
                source_path: c_unmatched.source_path.clone(),
                project_id: None,
            },
        ],
        true,
    )
    .unwrap();
    assert_eq!(batch_report.imported, vec!["py312-work/PROJ-101"]);
    assert_eq!(batch_report.skipped, vec!["orphan"]);
    assert!(batch_report.failed.is_empty());
}

#[test]
fn mcp_packages_crud_import_and_safe_merge_sync() {
    use helena_core::importer::{import_mcps_batch, scan_mcps_dir, McpImportItem, SkillScanMode};
    use serde_json::json;
    use std::collections::BTreeMap;

    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("library")).unwrap();

    // 1. Stow-mode scan & batch import
    let stow_src = tmp.path().join("stow-mcps");
    fs::create_dir_all(stow_src.join("mcps/docs/.github")).unwrap();
    fs::write(
        stow_src.join("mcps/docs/.github/mcp.json"),
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "context-docs": {
                    "type": "http",
                    "url": "https://example.invalid/mcp",
                    "tools": ["*"]
                }
            }
        }))
        .unwrap(),
    )
    .unwrap();
    let stow_scan = scan_mcps_dir(&store, &stow_src, SkillScanMode::Stow).unwrap();
    assert_eq!(stow_scan.candidates.len(), 1);
    assert_eq!(stow_scan.candidates[0].id, "docs");
    assert_eq!(stow_scan.candidates[0].server_names, vec!["context-docs"]);

    let batch = import_mcps_batch(
        &store,
        &[McpImportItem {
            id: stow_scan.candidates[0].id.clone(),
            source_path: stow_scan.candidates[0].source_path.clone(),
        }],
        false,
    )
    .unwrap();
    assert_eq!(batch.imported, vec!["docs"]);

    // 2. Recursive-mode scan & CRUD save
    let rec_src = tmp.path().join("rec-mcps/tools/search");
    fs::create_dir_all(&rec_src).unwrap();
    fs::write(
        rec_src.join("mcp.json"),
        serde_json::to_string_pretty(&json!({
            "description": "Search MCP",
            "mcpServers": {
                "web-search": {
                    "type": "local",
                    "command": "npx",
                    "args": ["-y", "example-search-mcp"]
                }
            }
        }))
        .unwrap(),
    )
    .unwrap();
    let rec_scan = scan_mcps_dir(&store, tmp.path().join("rec-mcps"), SkillScanMode::Recursive).unwrap();
    assert_eq!(rec_scan.candidates.len(), 1);
    assert_eq!(rec_scan.candidates[0].id, "search");

    let mut extra_servers = BTreeMap::new();
    extra_servers.insert(
        "local-db".to_string(),
        json!({ "type": "local", "command": "sqlite-mcp", "args": [] }),
    );
    store
        .save_mcp("sqlite", "Local SQLite helper", extra_servers)
        .unwrap();
    assert_eq!(store.list_mcps().unwrap().len(), 2);

    // 3. Safe non-destructive merge into an existing `.github/mcp.json` with unmanaged server + extra key
    let workspace = tmp.path().join("workspace");
    fs::create_dir_all(workspace.join(".github")).unwrap();
    fs::write(
        workspace.join(".github/mcp.json"),
        serde_json::to_string_pretty(&json!({
            "customTopLevel": true,
            "mcpServers": {
                "user-owned": {
                    "type": "http",
                    "url": "https://user.invalid/mcp"
                }
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let mut project = ProjectProfile {
        id: "mcp-proj".into(),
        name: "MCP Proj".into(),
        description: String::new(),
        workspace_path: Some(workspace.to_string_lossy().to_string()),
        development_branch: None,
        clients: vec![AgentClient::GithubCopilot],
        skills: vec![],
        mcps: vec!["docs".into(), "sqlite".into()],
        global_instructions: vec![],
        repos: vec![],
        sync_mode: Some(SyncMode::Copy),
        copilot_account: None,
    };
    store.save_project(project.clone()).unwrap();

    let applied = apply_sync(&store, "mcp-proj", None, false).unwrap();
    assert!(!applied.plan.has_conflicts());

    let merged: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(workspace.join(".github/mcp.json")).unwrap())
            .unwrap();
    assert_eq!(merged["customTopLevel"], json!(true));
    assert!(merged["mcpServers"]["user-owned"].is_object());
    assert!(merged["mcpServers"]["context-docs"].is_object());
    assert!(merged["mcpServers"]["local-db"].is_object());

    // 4. Unmanaged collision must conflict without overwriting
    let mut collide_servers = BTreeMap::new();
    collide_servers.insert(
        "user-owned".to_string(),
        json!({ "type": "http", "url": "https://hijack.invalid/mcp" }),
    );
    store
        .save_mcp("collide", "Conflicts with user server", collide_servers)
        .unwrap();
    project.mcps.push("collide".into());
    store.save_project(project.clone()).unwrap();
    let conflict_plan = plan_sync(&store, "mcp-proj", None).unwrap();
    assert!(conflict_plan.has_conflicts());
    assert!(apply_sync(&store, "mcp-proj", None, false).is_err());

    // 5. Deselecting `sqlite` and `collide` removes only `local-db`, preserving `user-owned` and `context-docs`
    project.mcps = vec!["docs".into()];
    store.save_project(project.clone()).unwrap();
    let reapplied = apply_sync(&store, "mcp-proj", None, false).unwrap();
    assert!(!reapplied.plan.has_conflicts());
    let after_deselect: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(workspace.join(".github/mcp.json")).unwrap())
            .unwrap();
    assert!(after_deselect["mcpServers"]["user-owned"].is_object());
    assert!(after_deselect["mcpServers"]["context-docs"].is_object());
    assert!(after_deselect["mcpServers"].get("local-db").is_none());

    // 6. `remove_sync` removes Helena-managed servers and preserves unmanaged user server
    let removed = remove_sync(&workspace).unwrap();
    assert!(!removed.has_conflicts());
    let after_remove: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(workspace.join(".github/mcp.json")).unwrap())
            .unwrap();
    assert_eq!(after_remove["customTopLevel"], json!(true));
    assert!(after_remove["mcpServers"]["user-owned"].is_object());
    assert!(after_remove["mcpServers"].get("context-docs").is_none());

    // 7. Deleting an MCP package detaches it from projects referencing it
    store.delete_mcp("docs").unwrap();
    assert!(store.get_project("mcp-proj").unwrap().mcps.is_empty());
}

#[test]
fn repo_catalog_remote_url_validation_persistence_and_git_detection() {
    let tmp = TempDir::new().unwrap();
    let store = HelenaStore::open_or_init(tmp.path().join("lib")).unwrap();
    let repo_dir = tmp.path().join("sample-repo");
    init_git_repo(&repo_dir, "main");

    // Configure an SSH origin remote and confirm probe_git_repo detects a clean HTTPS URL
    let status = Command::new("git")
        .arg("-C")
        .arg(&repo_dir)
        .args(["remote", "add", "origin", "git@github.com:example/sample-repo.git"])
        .status()
        .unwrap();
    assert!(status.success());

    let probe = helena_core::git::probe_git_repo(&repo_dir);
    assert!(probe.is_git_repo);
    assert_eq!(
        probe.remote_url.as_deref(),
        Some("https://github.com/example/sample-repo")
    );

    // Valid HTTPS URL persists cleanly
    let saved = store
        .upsert_repo(RepoCatalogEntry {
            id: "sample-repo".into(),
            local_path: repo_dir.to_string_lossy().to_string(),
            remote_url: Some("  https://github.com/example/sample-repo  ".into()),
            default_branch: Some("main".into()),
            description: "Sample".into(),
        })
        .unwrap();
    assert_eq!(
        saved.remote_url.as_deref(),
        Some("https://github.com/example/sample-repo")
    );
    let reloaded = store.load_config().unwrap();
    assert_eq!(
        reloaded.repos["sample-repo"].remote_url.as_deref(),
        Some("https://github.com/example/sample-repo")
    );

    // Blank remote_url normalizes to None
    let cleared = store
        .upsert_repo(RepoCatalogEntry {
            id: "sample-repo".into(),
            local_path: repo_dir.to_string_lossy().to_string(),
            remote_url: Some("   ".into()),
            default_branch: Some("main".into()),
            description: "Sample".into(),
        })
        .unwrap();
    assert_eq!(cleared.remote_url, None);

    // Unsafe or malformed schemes are rejected
    for bad in [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "not-a-url",
        "https://",
        "https://github.com/org/repo with spaces",
    ] {
        let res = store.upsert_repo(RepoCatalogEntry {
            id: "bad-repo".into(),
            local_path: repo_dir.to_string_lossy().to_string(),
            remote_url: Some(bad.into()),
            default_branch: None,
            description: String::new(),
        });
        assert!(res.is_err(), "expected error for remote_url={bad}");
    }
}
