# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] - 2026-12-21

### Breaking changes

- MCP tool names use underscores. Update client allowlists and calls from `rew.api_connect` to `rew_api_connect` and follow the same pattern for other tools.
- The server saves sessions and captures in `~/.rew-mcp` by default. Set `REW_MCP_DATA_DIR` to choose another private directory.
- Use the saved `measurement_id` for analysis and the source UUID for live REW requests. Comparisons return no score when the curves lack shared data.
- Per-measurement commands take named parameters. Failed connections and unverified measurements return tool errors. The empty recommendations template and unsupported resource subscriptions are gone.

### Added

- Pass `connection` to an individual API tool to work without a prior connect call.
- Record project, layout, microphone coordinates and room revision with each capture. Resume by session ID after restarting.

### Fixed

- Verify Java output selection and a unique new measurement before advancing a sweep sequence.
- Check live meter data and report unconfirmed stops. Manual generator and semi-automated calibration sessions request Stop after 60 seconds. Automatic level checks use an eight-second limit.
- Convert room dimensions correctly and compare every candidate on matched frequency bins.
- Adapt the REW client to API 0.9.5 and detect older meter configurations.

### Changed

- Tightened the npm package contents to ship only public-facing documentation.
- Updated the public docs to match the current tool and resource surface.
- Migrated ESLint to flat config format (ESLint v10 compatibility).
- Fixed lint errors across codebase.

## [1.0.0] - 2026-01-22

### Added

- **MCP Tools**
  - `rew.api_connect` - Connect to REW API
  - `rew.api_check_levels` - Mic input level checking with clipping detection
  - `rew.api_calibrate_spl` - Monitor level calibration to target SPL
  - `rew.api_measurement_session` - Guided L/R/Sub measurement sequence
  - `rew.analyze_room` - Full room analysis with prioritized recommendations
  - `rew.api_parse_text` - REW text export parsing
  - `rew.optimize_room` - Placement recommendations and validation

- **MCP Prompts**
  - `rew_calibration_full` - Complete calibration workflow
  - `rew_gain_staging` - Standalone level calibration
  - `rew_measurement_workflow` - Session-aware L/R/Sub sequence
  - `rew_optimization_workflow` - Iterative placement optimization

- **MCP Resources**
  - `session://{id}` - Session state and measurements
  - `measurement://{id}` - Full frequency response data
  - `recommendations://{id}` - Active recommendations
  - `history://{id}` - Measurement history

- **Analysis Capabilities**
  - Room mode detection and identification
  - SBIR (Speaker Boundary Interference Response) analysis
  - Stereo symmetry evaluation
  - GLM correction transparency (before/after comparison)
  - Target curve adherence scoring

- **Documentation**
  - Architecture guide
  - GLM context explanation
  - Analysis rules documentation
  - File format specifications

### Technical

- TypeScript strict mode with full type coverage
- 864 passing tests (74.85% coverage)
- Zod schema validation throughout
- CI/CD with multi-version Node.js testing (18, 20, 22)
- Automated npm publishing with provenance

[2.0.0]: https://github.com/koltyj/REW-mcp/releases/tag/v2.0.0
[1.0.0]: https://github.com/koltyj/rew-mcp/releases/tag/v1.0.0
