# ReARM CLI Tasks for Azure DevOps

This extension provides pipeline tasks to download and use the ReARM CLI tool.

## Prerequisites

For full functionality (branch synchronization and change detection), configure your pipeline checkout step with:

```yaml
steps:
  - checkout: self
    fetchDepth: 0
```

- **fetchDepth: 0** - Fetches full git history, required for accurate change detection between releases

Without these settings, the tasks will still work but branch sync will be skipped, builds will always be triggered and commit history will not be uploaded to ReARM properly.

## Tasks

### RearmCliInstall

Downloads and installs the ReARM CLI.

- Downloads from CloudFront CDN
- Supports both Windows and Linux agents
- Automatically detects the agent OS and downloads the appropriate binary
- Adds ReARM CLI to PATH
- Sets `RearmCli` output variable with the full path to the executable

**Using RearmCli in Bash Scripts:**

To use the `RearmCli` variable in subsequent bash tasks, you must give the task a `name` and reference the variable using that name:

```yaml
steps:
  - task: RearmCliInstall@1
    name: RearmCliInstall  # Required to reference output variables

  - bash: |
      echo "RearmCli path: $(RearmCliInstall.RearmCli)"
      "$(RearmCliInstall.RearmCli)" --version
    displayName: 'Use ReARM CLI'
```

### RearmReleaseInitialize

Synchronizes branches, checks for changes since last release, and initializes a pending release with ReARM. Sets `DO_BUILD` variable to indicate if a build is needed.

- If `version` is provided, uses `addrelease` command with the specified version
- If `version` is not provided, uses `getversion` command to obtain version from ReARM
- Exposes `REARM_FULL_VERSION` and `REARM_SHORT_VERSION` variables for use in subsequent tasks
- Fails the task when ReARM has already moved the new release to `REJECTED` or `CANCELLED` during `getversion` (for example a component policy or release trigger), so nothing is built for a release that will not accept it
- If the commit is signed (SSH or PGP), attaches the signature and the signed payload to the source code entry when the release is created, so ReARM can verify it and component policies that check the commit signature see a real verdict; unsigned commits are skipped. Sets `REARM_SIGNATURE_PRE_ATTACHED=true` when it attached them
- Appends `ReARM-Agent` and `ReARM-Agentic-Session` commit trailers, when present, to the commit subject it sends (RearmReleaseFinalize does the same), so ReARM can attribute commits made by AI agents

### RearmReleaseFinalize

Finalizes a release in ReARM with deliverable metadata and artifacts. Supports:
- Deliverable metadata (container images, binaries, etc.)
- Source code entry artifacts (SCE artifacts)
- Release artifacts (release notes, security reports)
- Deliverable artifacts (SBOMs, attestations)

When the lifecycle is `ASSEMBLED`, the ReARM backend finalizes the release natively - no separate finalizer call is made by the task.

### RearmAddMultiRelease

Submits several ReARM releases in one **all-or-nothing batch** via `rearm addreleases`. Unlike calling the single-release flow once per component, the backend fires product auto-integration only **once per affected feature set** for the whole batch (deduped) - use this when a CI run builds several component releases at once and you want a single product auto-integrate.

This is a **standalone** task: it derives nothing from the pipeline context and builds no metadata for you - you hand it the complete batch JSON. Provide the batch as inline `releases` JSON **or** point `infile` at a file on disk (if both are set, `infile` wins). Each element is shaped exactly like the single-release `addrelease` input (`ReleaseInputProg`) - `component` (or `vcsUri` + `repoPath`), `branch`, `version`, `lifecycle`, optional `sourceCodeEntry`, `outboundDeliverables`, `artifacts`, plus per-release flags such as `rebuildRelease`, `createComponentIfMissing` and `createComponentName`. Artifacts reference local files via their `filePath` field (resolved relative to `workingDirectory`); the CLI reads and uploads each file - you do not embed file bytes in the JSON.

### RearmSetProperties

Writes this pipeline's repository's custom properties to ReARM via `rearm setproperties`, so that property patterns can place the repository's components in feature sets. The properties come from pipeline variables, one `key=value` per line, and are written as the repository's CI properties (source `CI_KEY`), replacing the set this repository's pipelines wrote before.

- The repository is `Build.Repository.Uri` and must be registered in ReARM under that URI (RearmReleaseInitialize with `createComponent` does it)
- The key needs write on every component of the repository (an organization read-write key, or a component key when the repository has only that component)
- The commit time of `Build.SourceVersion` is sent as the observed time, so ReARM refuses the properties of an older commit (a warning, not a failure)
- Pull request builds are skipped; the step fails on error (`continueOnError: true` makes it non-fatal)
- Needs a ReARM CLI with the `setproperties` command

## Usage

### Install ReARM CLI

```yaml
steps:
  - task: RearmCliInstall@1

  - script: |
      rearm --version
    displayName: 'Run ReARM CLI'
```

### Initialize Release

```yaml
steps:
  - task: RearmCliInstall@1

  - task: RearmReleaseInitialize@1
    inputs:
      rearmApiKey: '$(REARM_API_KEY)'
      rearmApiKeyId: '$(REARM_API_KEY_ID)'
      rearmUrl: 'https://your-rearm-server.com'
      repoPath: '.'
      # version: '$(GitVersion.SemVer)'  # Optional - if not provided, version is obtained from ReARM

  - script: |
      echo "Version: $(REARM_FULL_VERSION)"
      echo "Short Version: $(REARM_SHORT_VERSION)"
      echo "Building..."
    condition: eq(variables['DO_BUILD'], 'true')
    displayName: 'Build (only if changes detected)'
```

### Finalize Release

```yaml
steps:
  - task: RearmCliInstall@1

  - task: RearmReleaseInitialize@1
    inputs:
      rearmApiKey: '$(REARM_API_KEY)'
      rearmApiKeyId: '$(REARM_API_KEY_ID)'
      rearmUrl: 'https://your-rearm-server.com'

  # ... your build steps (use $(REARM_FULL_VERSION) or $(REARM_SHORT_VERSION) for tagging) ...

  - task: RearmReleaseFinalize@1
    inputs:
      rearmApiKey: '$(REARM_API_KEY)'
      rearmApiKeyId: '$(REARM_API_KEY_ID)'
      rearmUrl: 'https://your-rearm-server.com'
      lifecycle: 'ASSEMBLED'
      odelId: 'myregistry.azurecr.io/myapp'
      odelType: 'CONTAINER'
      odelDigests: '$(DOCKER_SHA_256)'
      odelPurl: 'pkg:oci/myapp@sha256:abc123'
      odelArtsJson: '[{"bomFormat":"CYCLONEDX","type":"BOM","filePath":"./sbom.json"}]'
      sceArts: '[{"bomFormat":"CYCLONEDX","type":"BOM","filePath":"./source-sbom.json"}]'
      releaseArts: '[{"displayIdentifier":"release-notes","type":"RELEASE_NOTES","storedIn":"REARM","filePath":"./CHANGELOG.md"}]'
```

### Add Multiple Releases

Use `RearmAddMultiRelease` as a standalone task to submit several releases in one all-or-nothing batch. You hand it the complete batch JSON - either inline via `releases` or as a file via `infile` - and the task passes it through to `rearm addreleases`. Unlike the single-release flow, the backend fires product auto-integration once per affected feature set for the whole batch.

Each element of the array is shaped exactly like the single-release `addrelease` input (`ReleaseInputProg`). Two distinct paths are in play - do not conflate them: `workingDirectory` is the **task input** (the process directory the CLI runs from, where each artifact `filePath` resolves), whereas `repoPath` is a **per-release JSON field** that identifies each component inside a monorepo (paired with `vcsUri`). One batch can span many components, each with its own `repoPath`. For the exact JSON shape, refer to the [ReARM CLI documentation](https://github.com/relizaio/rearm-cli#20-use-case-send-batched-release-metadata-to-rearm).

**Inline JSON - a monorepo batch with two components:**

```yaml
steps:
  - task: RearmCliInstall@1

  - task: RearmAddMultiRelease@1
    inputs:
      rearmApiKey: '$(REARM_API_KEY)'
      rearmApiKeyId: '$(REARM_API_KEY_ID)'
      rearmUrl: 'https://your-rearm-server.com'
      releases: |
        [
          {
            "vcsUri": "github.com/acme/monorepo",
            "repoPath": "services/widget",
            "branch": "main",
            "version": "$(VERSION_WIDGET)",
            "lifecycle": "ASSEMBLED",
            "rebuildRelease": true,
            "sourceCodeEntry": { "commit": "$(Build.SourceVersion)", "uri": "github.com/acme/monorepo", "type": "git" },
            "artifacts": [
              { "displayIdentifier": "widget-sbom", "type": "BOM", "bomFormat": "CYCLONEDX", "filePath": "./services/widget/sbom.cdx.json" }
            ]
          },
          {
            "vcsUri": "github.com/acme/monorepo",
            "repoPath": "services/gadget",
            "branch": "main",
            "version": "$(VERSION_GADGET)",
            "lifecycle": "ASSEMBLED",
            "rebuildRelease": true,
            "sourceCodeEntry": { "commit": "$(Build.SourceVersion)", "uri": "github.com/acme/monorepo", "type": "git" },
            "artifacts": [
              { "displayIdentifier": "gadget-sbom", "type": "BOM", "bomFormat": "CYCLONEDX", "filePath": "./services/gadget/sbom.cdx.json" }
            ]
          }
        ]
```

**Auto-creating a missing component with a chosen name:**

```yaml
- task: RearmAddMultiRelease@1
  inputs:
    rearmApiKey: '$(REARM_API_KEY)'
    rearmApiKeyId: '$(REARM_API_KEY_ID)'
    rearmUrl: '$(REARM_URL)'
    releases: |
      [
        {
          "vcsUri": "github.com/acme/monorepo",
          "repoPath": "services/gizmo",
          "branch": "main",
          "version": "0.1.0",
          "createComponentIfMissing": true,
          "createComponentName": "gizmo",
          "createComponentVersionSchema": "semver"
        }
      ]
```

Without `createComponentName`, ReARM derives the new component's name from the VCS URI. Auto-creation requires an organization-wide read-write API key.

**From a file (`infile`) - mixing an existing component (by UUID) with a new one auto-created from its `vcsUri` + `repoPath`, plus a container deliverable and its SBOM:**

```yaml
steps:
  - task: RearmCliInstall@1

  - task: Bash@3
    displayName: 'Write release batch'
    inputs:
      targetType: inline
      script: |
        mkdir -p reliza
        cat > reliza/batch.json <<'EOF'
        [
          {
            "component": "5a813e39-c453-444e-85cd-b618b7de6108",
            "branch": "main",
            "version": "1.4.0",
            "lifecycle": "ASSEMBLED",
            "rebuildRelease": true,
            "artifacts": [
              { "displayIdentifier": "widget-sbom", "type": "BOM", "bomFormat": "CYCLONEDX", "filePath": "./services/widget/sbom.cdx.json" }
            ]
          },
          {
            "vcsUri": "github.com/acme/monorepo",
            "repoPath": "services/gizmo",
            "branch": "main",
            "version": "0.1.0",
            "lifecycle": "ASSEMBLED",
            "createComponentIfMissing": true,
            "createComponentName": "gizmo",
            "createComponentVersionSchema": "semver",
            "outboundDeliverables": [
              {
                "displayIdentifier": "registry.acme.com/gizmo:0.1.0",
                "type": "CONTAINER",
                "softwareMetadata": { "packageType": "CONTAINER", "digests": ["sha256:abc123"] },
                "artifacts": [
                  { "displayIdentifier": "gizmo-image-sbom", "type": "BOM", "bomFormat": "CYCLONEDX", "filePath": "./services/gizmo/image-sbom.cdx.json" }
                ]
              }
            ]
          }
        ]
        EOF

  - task: RearmAddMultiRelease@1
    inputs:
      rearmApiKey: '$(REARM_API_KEY)'
      rearmApiKeyId: '$(REARM_API_KEY_ID)'
      rearmUrl: 'https://your-rearm-server.com'
      infile: 'reliza/batch.json'
```

### Set Repository Properties

```yaml
steps:
  - task: RearmCliInstall@1

  - checkout: self

  - task: RearmSetProperties@1
    displayName: Send repository properties to ReARM
    condition: eq(variables['Build.SourceBranch'], 'refs/heads/main')
    inputs:
      rearmApiKey: '$(REARM_API_KEY)'
      rearmApiKeyId: '$(REARM_API_KEY_ID)'
      rearmUrl: 'https://your-rearm-server.com'
      properties: |
        team=$(rearmTeam)
        tier=gold
```

Use a secret variable for the key (`REARM_API_KEY` marked secret), never the key as plain text: a run with `system.debug` true logs the task's inputs, and the agent masks only secret variables. Never put a secret in `properties`: property values are stored in ReARM and readable by everyone who can read the repository's components. Do not make the variables used in `properties` settable at queue time.

Any job holding a key with write on the repository's components can write these properties, from any branch. The `condition` on the main branch prevents accidental writes but is not a control: a pipeline whose builds on every branch hold such a key (for example, release steps that run on every branch with the same key) lets everyone who can push a branch or edit the pipeline write the set, so accept `CI_KEY` in a property pattern only with that trust in mind. Main-only writes need that no build of another branch holds a key that can write the set (an organization read-write key, RBAC write on every component, or the component key of a single-component repository). A write from another branch with a later commit date makes main's runs stale until a newer main commit is built.

## Task Reference

### RearmCliInstall Inputs

| Input | Required | Default | Description |
|-------|----------|---------|-------------|
| `rearmCliVersion` | No | `26.12.1` | Version of the ReARM CLI to install. Verified against a built-in SHA256 digest for the default version. |
| `rearmCliSha256` | No | - | SHA256 digest of the CLI archive for your platform/arch. Required when overriding `rearmCliVersion` to a non-default version; otherwise the task falls back to the default pinned version. |

### RearmReleaseInitialize Inputs

| Input | Required | Default | Description |
|-------|----------|---------|-------------|
| `rearmApiKey` | Yes | - | API Key for ReARM authentication |
| `rearmApiKeyId` | Yes | - | API Key ID for ReARM authentication |
| `rearmUrl` | Yes | - | ReARM server URL |
| `repoPath` | No | `.` | Directory of the component inside the repository; git and the CLI run there. ReARM identifies and names the component by this path, so give it relative to the repository root (e.g. `src/MyApp`). An absolute path such as `$(Build.SourcesDirectory)/src/MyApp` is converted to the repository-relative path with `/` separators; one outside the checked-out repository fails the task. A relative path is normalized the same way (`./src/MyApp`, `src\MyApp` and `src/MyApp/` all become `src/MyApp`). |
| `branch` | No | Current branch | Branch name |
| `version` | No | - | Version string. If not provided, version is obtained from ReARM via getversion. |
| `createComponent` | No | `false` | Create component if it doesn't exist. Requires organization-wide read-write API key. |
| `createComponentVersionSchema` | No | `semver` | Version schema for new component (semver, calver_reliza, calver_ubuntu, etc.) |
| `createComponentBranchVersionSchema` | No | `semver` | Feature branch version schema for new component |
| `createComponentName` | No | - | Display name for the new component. Only used with createComponent, and only when the component does not yet exist. If not set, ReARM derives the name from the VCS URI. Requires an organization-wide read-write API key. |
| `vcsDisplayName` | No | - | Display name for the VCS. Only used with createComponent. If not supplied, ReARM default logic will be used. |
| `perspective` | No | - | Perspective UUID to create the component in. Only used with createComponent, and only when the component does not yet exist. Needed when the API key is scoped to a perspective rather than the whole organization (the key needs WRITE on it). ReARM Pro only. |
| `allowRebuild` | No | `false` | Allow rebuilding release on CI reruns. If true, existing releases will be rebuilt instead of rejected. |

### RearmReleaseInitialize Outputs

| Variable | Description |
|----------|--------------|
| `DO_BUILD` | Whether a build should be performed (`true`/`false`) |
| `LAST_COMMIT` | The last commit from the previous release |
| `REARM_FULL_VERSION` | Full version string from ReARM |
| `REARM_SHORT_VERSION` | Docker-tag-safe version string from ReARM |

### RearmReleaseFinalize Inputs

| Input | Required | Default | Description |
|-------|----------|---------|-------------|
| `rearmApiKey` | Yes | - | API Key for ReARM authentication |
| `rearmApiKeyId` | Yes | - | API Key ID for ReARM authentication |
| `rearmUrl` | Yes | - | ReARM server URL |
| `repoPath` | No | `.` | Directory of the component inside the repository; git and the CLI run there. ReARM identifies and names the component by this path, so give it relative to the repository root (e.g. `src/MyApp`). An absolute path such as `$(Build.SourcesDirectory)/src/MyApp` is converted to the repository-relative path with `/` separators; one outside the checked-out repository fails the task. A relative path is normalized the same way (`./src/MyApp`, `src\MyApp` and `src/MyApp/` all become `src/MyApp`). |
| `lifecycle` | No | `ASSEMBLED` | Release lifecycle (ASSEMBLED, DRAFT, REJECTED) |
| `odelId` | No | - | Deliverable identifier (e.g., container image name) |
| `odelType` | No | - | Deliverable type (CONTAINER, APPLICATION, LIBRARY, etc.) |
| `odelDigests` | No | - | Deliverable digests (e.g., sha256:abc123) |
| `odelPurl` | No | - | Package URL (PURL) for the deliverable |
| `odelBuildId` | No | Azure build number | Build ID for the deliverable |
| `odelBuildUri` | No | Azure build URI | URI of the build |
| `odelCiMeta` | No | `azuredevops` | CI system metadata |
| `odelArtsJson` | No | - | JSON array of deliverable artifacts |
| `sceArts` | No | - | JSON array of source code entry artifacts |
| `releaseArts` | No | - | JSON array of release artifacts |
| `createComponentVersionSchema` | No | `semver` | Version schema for new component (semver, calver_reliza, calver_ubuntu, etc.) |
| `createComponentBranchVersionSchema` | No | `semver` | Feature branch version schema for new component |
| `vcsDisplayName` | No | - | Display name for the VCS. Only used with createComponent. If not supplied, ReARM default logic will be used. |
| `perspective` | No | - | Perspective UUID to create the component in. Only used with createComponent, and only when the component does not yet exist. Needed when the API key is scoped to a perspective rather than the whole organization (the key needs WRITE on it). ReARM Pro only. |
| `allowRebuild` | No | `false` | Allow rebuilding release on CI reruns. If true, existing releases will be rebuilt instead of rejected. |

### RearmSetProperties Inputs

| Input | Required | Default | Description |
|-------|----------|---------|-------------|
| `rearmApiKey` | Yes | - | API Key for ReARM authentication. Use a secret variable, for example `$(REARM_API_KEY)` marked secret, never the key as plain text. A run with `system.debug` true logs the task's inputs, and the agent masks only secret variables. |
| `rearmApiKeyId` | Yes | - | API Key ID for ReARM authentication |
| `rearmUrl` | Yes | - | ReARM server URL |
| `properties` | No | - | One property per line as `key=value`, written to ReARM as this pipeline's repository's CI properties (source `CI_KEY`), replacing the set this repository's pipelines wrote before. The value is everything after the first `=`; spaces and tabs around the key and the value are removed, so a value cannot begin or end with a space or tab; the same key on several lines gives several values. Blank lines and lines starting with `#` are skipped, so a key cannot begin with `#`. Use `$(variable)` macros here, never in a script; a `$(...)` left unexpanded (an undefined variable) fails the task. Never put a secret here. |
| `includeKeys` | No | - | Send only the properties whose key matches one of these globs (one per line or comma-separated). |
| `allowEmpty` | No | `false` | Allow an empty set: with no property left, the repository's `CI_KEY` set in ReARM is cleared. |
| `workingDirectory` | No | Sources directory | A directory inside this pipeline's checkout; git reads the commit time there, which ReARM uses to refuse properties of an older commit. |

### RearmAddMultiRelease Inputs

| Input | Required | Default | Description |
|-------|----------|---------|-------------|
| `rearmApiKey` | Yes | - | API Key for ReARM authentication |
| `rearmApiKeyId` | Yes | - | API Key ID for ReARM authentication |
| `rearmUrl` | Yes | - | ReARM server URL |
| `releases` | No | - | JSON array of release objects (`ReleaseInputProg` shape). Provide this **or** `infile`; if both are set, `infile` wins. |
| `infile` | No | - | Path (relative to `workingDirectory`, or absolute) to a JSON file containing the release array. Takes precedence over `releases`. |
| `stripbom` | No | `true` | Set to `false` to disable BOM stripping for digest matching; applied to every artifact in the batch. |
| `workingDirectory` | No | Workspace root | Process directory the CLI runs from - the base every artifact `filePath` (and a relative `infile`) resolves against. **Not** a per-release repo path (that's the `repoPath` field inside each JSON element). |

### RearmAddMultiRelease - Per-Release Object Schema

Each element of the batch array is shaped exactly like the single-release `addrelease` input (`ReleaseInputProg`). The task passes the JSON through to `rearm addreleases` unchanged, so the authoritative field reference is the [ReARM CLI documentation](https://github.com/relizaio/rearm-cli#20-use-case-send-batched-release-metadata-to-rearm). Commonly used fields:

| Field | Required | Description |
|-------|----------|-------------|
| `component` | One of `component` or (`vcsUri` + `repoPath`) | Component UUID for an existing component. |
| `vcsUri` | One of `component` or (`vcsUri` + `repoPath`) | VCS URI identifying the component (paired with `repoPath`). |
| `repoPath` | With `vcsUri` | Path identifying the component inside a monorepo. |
| `branch` | Yes | Branch name for the release. |
| `version` | Yes | Version string for the release. |
| `lifecycle` | No | Release lifecycle: `ASSEMBLED`, `DRAFT`, or `REJECTED` (case-insensitive). |
| `rebuildRelease` | No | Rebuild an existing release with the same version instead of rejecting it (e.g. on a CI rerun). |
| `createComponentIfMissing` | No | Auto-create the component from `vcsUri` + `repoPath` if it does not exist. Requires an organization-wide read-write API key. |
| `createComponentName` | No | Display name for the auto-created component. Only used with `createComponentIfMissing`, and only when the component does not yet exist. If not set, ReARM derives the name from the VCS URI. |
| `createComponentVersionSchema` | No | Version schema for the auto-created component (`semver`, `calver_reliza`, `calver_ubuntu`, etc.). |
| `sourceCodeEntry` | No | Source code entry object (`commit`, `uri`, `type`, optional `artifacts`, etc.). |
| `outboundDeliverables` | No | Array of deliverable objects (`displayIdentifier`, `type`, `softwareMetadata`, `artifacts`, etc.). |
| `artifacts` | No | Release-level artifact objects. Each references a local file via its `filePath` (resolved relative to `workingDirectory`). |

**Notes:**
- The whole batch is sent in one all-or-nothing call - if any release fails, none are created.
- Artifacts reference local files via their `filePath` field; the CLI reads and uploads each file. Do not embed file bytes in the JSON.

## Support

For issues and feature requests, visit the [GitHub repository](https://github.com/relizaio/rearm-ado-extension).
