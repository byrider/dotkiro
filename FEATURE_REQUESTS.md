# Feature Requests

Backlog of proposed enhancements for dotkiro. Convert to GitHub issues when ready.

---

## feat: sync conventions to Kiro Web

### Summary
Today dotkiro syncs conventions to a filesystem target (`.kiro/` or `~/.kiro`). This works for the Kiro IDE/CLI, where there's a local filesystem. Kiro Web runs in the browser and has no local `~/.kiro` for the CLI to write to, so global conventions don't reach web sessions.

### Motivation
Byrider devs increasingly use Kiro Web. If conventions only land on local disk, web sessions miss the shared steering/skills/agents/prompts/hooks — defeating the "consistent conventions everywhere" goal.

### Open question (carried over from the dotkiro-fork spec)
We need to confirm what `.kiro/` resolution Kiro Web actually supports (global config, hooks, agents) before designing a sync path. Validate against the `kirodotdev/kiro` repo.

### Possible directions
- A web-targeted sync mode that writes conventions to wherever Kiro Web reads them (e.g. a backing store / API rather than a local path)
- Server-side or account-level convention storage that both IDE and Web resolve from
- Document explicitly which features are CLI/IDE-only vs. web-capable

### Acceptance criteria (draft)
- [ ] Investigate and document Kiro Web's `.kiro/` resolution model
- [ ] Decide whether dotkiro pushes to web, or web pulls from a shared source
- [ ] Conventions authored in `hi-kiro` are visible in a Kiro Web session

---

## feat: support both v2 and v3 .kiro syntax, globally configurable

### Summary
Add support for emitting/handling both v2 and v3 `.kiro` syntax, with the active syntax version configurable globally in dotkiro config.

### Motivation
Kiro's `.kiro/` format is evolving (v2 -> v3). During the transition, different repos/harnesses may expect different syntax versions. dotkiro should let an admin pin or select the syntax version centrally so the whole org rolls forward together, rather than per-repo guesswork.

### Proposed config
A global setting (e.g. in `~/.config/dotkiro/config.json` or `.dotkirorc`):

```json
{
  "syntax": "v3"
}
```

- `syntax: "v2"` -> emit/validate v2 conventions
- `syntax: "v3"` -> emit/validate v3 conventions
- Default + layering follows the existing config precedence (defaults -> user config -> .dotkirorc -> CLI flags)

### Considerations
- How does syntax version interact with source repos that ship a specific version? (validate-on-sync vs. transform-on-sync)
- Should there be a `--syntax` CLI flag escape hatch, mirroring `--branch`/`--target`?
- Migration/compat: what happens when a v2 source is synced under a `v3` setting? (transform, warn, or reject)

### Acceptance criteria (draft)
- [ ] `syntax` config field accepted and validated (`v2` | `v3`)
- [ ] Honors config layering + optional `--syntax` flag
- [ ] Documented behavior when source syntax != configured syntax
